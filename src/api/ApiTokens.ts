/**
 * API tokens: long-lived, issued on the tokens tab, exchanged for the API's short-lived JWTs. A token reads
 * `rpl_<tokenId>_<secret>`: the tokenId (16 hex characters) finds the item, the secret (32 random bytes, base64url)
 * proves it. Only a SHA-256 of the secret is stored, so the token is shown once, when issued, and never again.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

export const TOKEN_PREFIX = 'rpl_';
const TOKEN_ID = /^[0-9a-f]{16}$/;

/** A token as stored: everything but the secret */
export type TokenRecord = {
  tokenId: string;
  /** SHA-256 of the secret, base64url */
  secretHash: string;
  /** The buPrincipal who issued it, and whose roles it carries */
  owner: string;
  label: string;
  createdAt: string;
  /** None: the token never expires */
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
  revokedBy?: string;
};

/** A token as the tokens tab shows it: never its hash */
export type TokenView = Omit<TokenRecord, 'secretHash'> & { status: 'active' | 'expired' | 'revoked' };

export const hashSecret = (secret: string): string => createHash('sha256').update(secret, 'utf8').digest('base64url');

/** A new token: what to give its owner once, and what to store */
export const newToken = (params: { owner: string; label: string; expiresAt?: string; now: Date }): { token: string; record: TokenRecord } => {
  const tokenId = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return {
    token: `${TOKEN_PREFIX}${tokenId}_${secret}`,
    record: {
      tokenId,
      secretHash: hashSecret(secret),
      owner: params.owner,
      label: params.label,
      createdAt: params.now.toISOString(),
      ...(params.expiresAt ? { expiresAt: params.expiresAt } : {})
    }
  };
};

/** A token's parts, or undefined when it isn't shaped as one */
export const parseToken = (token: string): { tokenId: string; secret: string } | undefined => {
  if (!token.startsWith(TOKEN_PREFIX)) {
    return undefined;
  }
  const rest = token.slice(TOKEN_PREFIX.length);
  const split = rest.indexOf('_');
  const tokenId = rest.slice(0, split);
  const secret = rest.slice(split + 1);
  return split > 0 && TOKEN_ID.test(tokenId) && secret.length >= 32 ? { tokenId, secret } : undefined;
};

/** Whether the secret is the one whose hash is stored, compared in constant time */
export const secretMatches = (secret: string, record: TokenRecord): boolean => {
  const given = Buffer.from(hashSecret(secret));
  const stored = Buffer.from(record.secretHash);
  return given.length === stored.length && timingSafeEqual(given, stored);
};

export const statusOf = (record: TokenRecord, now: Date): TokenView['status'] =>
  record.revokedAt ? 'revoked' : record.expiresAt && Date.parse(record.expiresAt) <= now.getTime() ? 'expired' : 'active';

export const viewOf = (record: TokenRecord, now: Date): TokenView => {
  const { secretHash, ...view } = record;
  return { ...view, status: statusOf(record, now) };
};

export interface TokenStore {
  put(record: TokenRecord): Promise<void>;
  get(tokenId: string): Promise<TokenRecord | undefined>;
  /** The owner's tokens, newest first */
  ofOwner(owner: string): Promise<TokenRecord[]>;
  /** Every token, newest first (an Admin's view; human-scale) */
  all(): Promise<TokenRecord[]>;
  /** Set some of a token's fields (its use, its revocation) */
  update(tokenId: string, fields: Partial<Pick<TokenRecord, 'lastUsedAt' | 'revokedAt' | 'revokedBy'>>): Promise<void>;
}

const newestFirst = (a: TokenRecord, b: TokenRecord) => b.createdAt.localeCompare(a.createdAt) || a.tokenId.localeCompare(b.tokenId);

/** Offline runs and tests: kept in memory for the life of the process */
export class InMemoryTokenStore implements TokenStore {
  private readonly records = new Map<string, TokenRecord>();

  async put(record: TokenRecord): Promise<void> {
    this.records.set(record.tokenId, structuredClone(record));
  }

  async get(tokenId: string): Promise<TokenRecord | undefined> {
    const record = this.records.get(tokenId);
    return record && structuredClone(record);
  }

  async ofOwner(owner: string): Promise<TokenRecord[]> {
    return (await this.all()).filter(record => record.owner === owner);
  }

  async all(): Promise<TokenRecord[]> {
    return [...this.records.values()].map(record => structuredClone(record)).sort(newestFirst);
  }

  async update(tokenId: string, fields: Partial<TokenRecord>): Promise<void> {
    const record = this.records.get(tokenId);
    if (record) {
      Object.assign(record, fields);
    }
  }
}

/** The tokens table's name, and its index by owner, which the stack creates (Phase 7) */
export const TOKENS_TABLE = 'TOKENS_TABLE';
export const OWNER_INDEX = 'owner-index';

type DocumentClient = Pick<DynamoDBDocumentClient, 'send'>;

/** The tokens table: partition key `tokenId`, and a global secondary index on `owner` */
export class DynamoDbTokenStore implements TokenStore {
  constructor(readonly tableName: string, private readonly client: DocumentClient) {}

  static fromEnvironment(region?: string): DynamoDbTokenStore {
    const tableName = process.env[TOKENS_TABLE];
    if (!tableName) {
      throw new Error(`The tokens table is named by ${TOKENS_TABLE}, which is not set`);
    }
    return new DynamoDbTokenStore(tableName, DynamoDBDocumentClient.from(new DynamoDBClient(region ? { region } : {})));
  }

  async put(record: TokenRecord): Promise<void> {
    // Never over an existing token: a repeated tokenId (16 random hex characters) is refused, not written
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: record, ConditionExpression: 'attribute_not_exists(tokenId)' }));
  }

  async get(tokenId: string): Promise<TokenRecord | undefined> {
    const result = await this.client.send(new GetCommand({ TableName: this.tableName, Key: { tokenId }, ConsistentRead: true }));
    return result.Item as TokenRecord | undefined;
  }

  async ofOwner(owner: string): Promise<TokenRecord[]> {
    return (await this.pages(ExclusiveStartKey => new QueryCommand({
      TableName: this.tableName, IndexName: OWNER_INDEX, KeyConditionExpression: '#owner = :owner',
      ExpressionAttributeNames: { '#owner': 'owner' }, ExpressionAttributeValues: { ':owner': owner }, ExclusiveStartKey
    }))).sort(newestFirst);
  }

  async all(): Promise<TokenRecord[]> {
    return (await this.pages(ExclusiveStartKey => new ScanCommand({ TableName: this.tableName, ExclusiveStartKey }))).sort(newestFirst);
  }

  async update(tokenId: string, fields: Partial<TokenRecord>): Promise<void> {
    const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
    if (!entries.length) {
      return;
    }
    await this.client.send(new UpdateCommand({
      TableName: this.tableName,
      Key: { tokenId },
      // Only an existing token: an update never makes one
      ConditionExpression: 'attribute_exists(tokenId)',
      UpdateExpression: `SET ${entries.map((_, i) => `#f${i} = :v${i}`).join(', ')}`,
      ExpressionAttributeNames: Object.fromEntries(entries.map(([name], i) => [`#f${i}`, name])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([, value], i) => [`:v${i}`, value]))
    }));
  }

  private async pages(command: (start?: Record<string, unknown>) => QueryCommand | ScanCommand): Promise<TokenRecord[]> {
    const records: TokenRecord[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(command(ExclusiveStartKey) as any) as { Items?: unknown[]; LastEvaluatedKey?: Record<string, unknown> };
      records.push(...(result.Items ?? []) as TokenRecord[]);
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return records;
  }
}
