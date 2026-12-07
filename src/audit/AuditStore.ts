/**
 * The audit trail's store: appended to, and listed newest first, optionally only one person's records or one event's.
 * Adapted from the fargate dashboard's AuditStore.ts (integration-huron-person-fargate/dashboard/src/audit/), with
 * this service's entries (searches, token exchanges, issues and revocations, role changes) and a TTL: items expire
 * AUDIT_RETENTION_DAYS after they are written.
 *
 * Nothing in an entry identifies a searched person: src/audit/Audit.ts masks those values before they get here.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'crypto';
import { PrincipalResolver } from '../platform/authorization/Principal';

export const AUDIT_EVENTS = ['search', 'token:exchange', 'token:issue', 'token:revoke', 'access:change'] as const;
export type AuditEvent = typeof AUDIT_EVENTS[number];
export const isAuditEvent = (value: unknown): value is AuditEvent => AUDIT_EVENTS.includes(value as AuditEvent);

/** A search parameter as recorded: as given, or for a value that identifies a person, `hmac:<keyed hash>` */
export type AuditValue = string | number | boolean | string[];

export type AuditEntry = {
  event: AuditEvent;
  /** The page (`ui`) or the API (`api`) */
  via: 'ui' | 'api';
  /** Who: the signed-in user, or the API token's owner */
  actor: string;
  /** The API token the request came with */
  tokenId?: string;
  /** What it was done to: a token revoked or issued, a person whose roles changed */
  target?: string;
  /** A search's parameters, identifying values masked */
  parameters?: Record<string, AuditValue>;
  /** A search's people on this page (1 for one person) */
  results?: number;
  /** A search's total, when Huron gave one */
  total?: number;
  status: number;
  /** SUCCEEDED for a 2xx answer, REFUSED for a 4xx, FAILED for a 5xx */
  outcome: 'SUCCEEDED' | 'REFUSED' | 'FAILED';
  /** A short note: a refusal's error code, the roles saved */
  detail?: string;
};

export type AuditRecord = AuditEntry & { id: string; at: string };

export type AuditPage = { items: AuditRecord[]; cursor?: string };

export type AuditQuery = { cursor?: string; limit?: number; actor?: string; event?: string };

export class AuditError extends Error {
  constructor(message: string, readonly code: 'INVALID_CURSOR' | 'INVALID_LIMIT' | 'INVALID_FILTER') {
    super(message);
    this.name = 'AuditError';
  }
}

export interface AuditStore {
  append(entry: AuditEntry, at?: Date): Promise<AuditRecord>;
  list(query?: AuditQuery): Promise<AuditPage>;
}

/** How long a record is kept (DynamoDB's TTL removes it, within a day or two of that) */
export const AUDIT_RETENTION_DAYS = 90;
/** Every record shares one partition: the volume is human-scale, and one partition lists them all in time order */
export const AUDIT_PARTITION = 'AUDIT';
/** The index listing one person's records in time order */
export const ACTOR_INDEX = 'actor-index';
export const AUDIT_LIMITS = { DEFAULT: 50, MAX: 100 };

const sortKeyOf = (record: { at: string; id: string }) => `${record.at}#${record.id}`;

const checkQuery = (query: AuditQuery): { limit: number; actor?: string; event?: AuditEvent } => {
  const limit = query.limit ?? AUDIT_LIMITS.DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_LIMITS.MAX) {
    throw new AuditError(`limit must be a whole number from 1 to ${AUDIT_LIMITS.MAX}`, 'INVALID_LIMIT');
  }
  let actor: string | undefined;
  if (query.actor) {
    const resolution = PrincipalResolver.resolve(query.actor);
    if (!resolution.ok) {
      throw new AuditError(resolution.reason, 'INVALID_FILTER');
    }
    actor = resolution.buPrincipal;
  }
  if (query.event && !isAuditEvent(query.event)) {
    throw new AuditError(`Not an event: ${query.event} (known: ${AUDIT_EVENTS.join(', ')})`, 'INVALID_FILTER');
  }
  return { limit, actor, event: query.event as AuditEvent | undefined };
};

const encodeCursor = (key: Record<string, any>): string => Buffer.from(JSON.stringify(key)).toString('base64url');

const decodeCursor = (cursor: string): Record<string, any> => {
  try {
    const key = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (key && typeof key === 'object' && typeof key.sk === 'string') {
      return key;
    }
  } catch {
    // Refused below
  }
  throw new AuditError('The cursor is not one this list gave', 'INVALID_CURSOR');
};

/**
 * A record's id: a sequence number of this process, then a random UUID, so two records one Lambda instance writes in
 * the same millisecond keep the order they were written in.
 */
let sequence = 0;
const SEQUENCE_DIGITS = 8;
const newId = (): string => {
  sequence = (sequence + 1) % 36 ** SEQUENCE_DIGITS;
  return `${sequence.toString(36).padStart(SEQUENCE_DIGITS, '0')}-${randomUUID()}`;
};

const newRecord = (entry: AuditEntry, at: Date): AuditRecord => {
  const record: AuditRecord = { ...entry, id: newId(), at: at.toISOString() };
  // Leave out what isn't there, rather than keeping undefined attributes
  (Object.keys(record) as (keyof AuditRecord)[]).forEach(key => record[key] === undefined && delete record[key]);
  return record;
};

/** Offline runs and tests: kept in memory for the life of the process */
export class InMemoryAuditStore implements AuditStore {
  private readonly records: AuditRecord[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  async append(entry: AuditEntry, at: Date = this.now()): Promise<AuditRecord> {
    const record = newRecord(entry, at);
    this.records.push(record);
    return record;
  }

  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const { limit, actor, event } = checkQuery(query);
    const after = query.cursor ? decodeCursor(query.cursor).sk : undefined;
    const matching = [...this.records]
      .sort((a, b) => sortKeyOf(b).localeCompare(sortKeyOf(a)))
      .filter(r => (!after || sortKeyOf(r) < after) && (!actor || r.actor === actor) && (!event || r.event === event));
    const items = matching.slice(0, limit);
    return { items, ...(matching.length > limit && { cursor: encodeCursor({ sk: sortKeyOf(items[items.length - 1]) }) }) };
  }
}

/** The audit table's name, which the stack sets (Phase 7) */
export const AUDIT_TABLE = 'AUDIT_TABLE';

/**
 * The audit table: partition key `pk` (always `AUDIT`), sort key `sk` (`<ISO time>#<id>`, so a Query lists newest
 * first), the `actor-index` (partition key `actor`, sort key `sk`) for one person's, and `expiresAt` (epoch seconds)
 * for TTL.
 */
export class DynamoDbAuditStore implements AuditStore {
  constructor(readonly tableName: string, private readonly client: Pick<DynamoDBDocumentClient, 'send'>, private readonly now: () => Date = () => new Date()) {}

  static fromEnvironment(region?: string): DynamoDbAuditStore {
    const tableName = process.env[AUDIT_TABLE];
    if (!tableName) {
      throw new Error(`The audit table is named by ${AUDIT_TABLE}, which is not set`);
    }
    return new DynamoDbAuditStore(tableName, DynamoDBDocumentClient.from(new DynamoDBClient(region ? { region } : {})));
  }

  async append(entry: AuditEntry, at: Date = this.now()): Promise<AuditRecord> {
    const record = newRecord(entry, at);
    const expiresAt = Math.floor(at.getTime() / 1000) + AUDIT_RETENTION_DAYS * 24 * 60 * 60;
    await this.client.send(new PutCommand({
      TableName: this.tableName,
      Item: { pk: AUDIT_PARTITION, sk: sortKeyOf(record), ...record, expiresAt },
      // A new id never collides; refuse rather than overwrite if it somehow did
      ConditionExpression: 'attribute_not_exists(sk)'
    }));
    return record;
  }

  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const { limit, actor, event } = checkQuery(query);
    let ExclusiveStartKey: Record<string, any> | undefined;
    if (query.cursor) {
      const key = decodeCursor(query.cursor);
      // A cursor continues the list it came from: the same partition, and the same person's when filtered
      const fits = actor ? key.actor === actor && key.pk === AUDIT_PARTITION : key.pk === AUDIT_PARTITION && key.actor === undefined;
      if (!fits) {
        throw new AuditError('The cursor is not one this list gave', 'INVALID_CURSOR');
      }
      ExclusiveStartKey = key;
    }

    const items: AuditRecord[] = [];
    // Each Query evaluates at most the records still wanted, so the filter can only return fewer, never too many,
    // and LastEvaluatedKey is exactly where the next page starts
    do {
      const result = await this.client.send(new QueryCommand({
        TableName: this.tableName,
        ...(actor
          ? { IndexName: ACTOR_INDEX, KeyConditionExpression: 'actor = :key', ExpressionAttributeValues: { ':key': actor, ...(event && { ':event': event }) } }
          : { KeyConditionExpression: 'pk = :key', ExpressionAttributeValues: { ':key': AUDIT_PARTITION, ...(event && { ':event': event }) } }),
        ...(event && { FilterExpression: '#event = :event', ExpressionAttributeNames: { '#event': 'event' } }),
        ScanIndexForward: false,
        Limit: limit - items.length,
        ExclusiveStartKey
      })) as { Items?: Record<string, any>[]; LastEvaluatedKey?: Record<string, any> };
      items.push(...(result.Items ?? []).map(DynamoDbAuditStore.recordOf));
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey && items.length < limit);

    return { items, ...(ExclusiveStartKey && { cursor: encodeCursor(ExclusiveStartKey) }) };
  }

  private static recordOf(item: Record<string, any>): AuditRecord {
    const { pk, sk, expiresAt, ...record } = item;
    return record as AuditRecord;
  }
}
