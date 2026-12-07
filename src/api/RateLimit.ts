/**
 * The API's rate limit: requests per API token per minute (exchanges and calls alike), counted by the token's id. One
 * counter a token a minute, incremented in one write; over the limit gives 429 with Retry-After. The showcase has no
 * limit.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

/** The limit, which the stack sets from the context's RATE_LIMIT.requestsPerMinute */
export const RATE_LIMIT_PER_MINUTE = 'RATE_LIMIT_PER_MINUTE';
export const DEFAULT_REQUESTS_PER_MINUTE = 60;

export const requestsPerMinute = (): number => {
  const value = Number(process.env[RATE_LIMIT_PER_MINUTE]);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_REQUESTS_PER_MINUTE;
};

export interface RateStore {
  /** Count one request by the token in the minute holding `now`, and answer the minute's count so far */
  hit(tokenId: string, now: Date): Promise<number>;
}

const minuteOf = (now: Date): number => Math.floor(now.getTime() / 60_000);

/** Offline runs and tests: counts kept in memory, the past minutes' dropped */
export class InMemoryRateStore implements RateStore {
  private readonly counts = new Map<string, number>();
  private minute = -1;

  async hit(tokenId: string, now: Date): Promise<number> {
    const minute = minuteOf(now);
    if (minute !== this.minute) {
      this.counts.clear();
      this.minute = minute;
    }
    const count = (this.counts.get(tokenId) ?? 0) + 1;
    this.counts.set(tokenId, count);
    return count;
  }
}

/** The rate table's name, which the stack sets (Phase 7) */
export const RATE_TABLE = 'RATE_TABLE';

/** The rate table: partition key `key` (`<tokenId>#<minute>`), a `count`, and `expiresAt` (epoch seconds) for TTL */
export class DynamoDbRateStore implements RateStore {
  constructor(readonly tableName: string, private readonly client: Pick<DynamoDBDocumentClient, 'send'>) {}

  static fromEnvironment(region?: string): DynamoDbRateStore {
    const tableName = process.env[RATE_TABLE];
    if (!tableName) {
      throw new Error(`The rate table is named by ${RATE_TABLE}, which is not set`);
    }
    return new DynamoDbRateStore(tableName, DynamoDBDocumentClient.from(new DynamoDBClient(region ? { region } : {})));
  }

  async hit(tokenId: string, now: Date): Promise<number> {
    const minute = minuteOf(now);
    const result = await this.client.send(new UpdateCommand({
      TableName: this.tableName,
      Key: { key: `${tokenId}#${minute}` },
      UpdateExpression: 'ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expires)',
      ExpressionAttributeNames: { '#count': 'count' },
      // Kept a few minutes past its own, then removed by DynamoDB's TTL
      ExpressionAttributeValues: { ':one': 1, ':expires': (minute + 5) * 60 },
      ReturnValues: 'UPDATED_NEW'
    }));
    return Number(result.Attributes?.count ?? 1);
  }
}

/** Whether the request may go ahead, and if not, when to try again */
export const checkRate = async (store: RateStore, tokenId: string, now: Date, limit: number = requestsPerMinute()):
  Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> => {
  const count = await store.hit(tokenId, now);
  return count <= limit ? { allowed: true } : { allowed: false, retryAfterSeconds: 60 - now.getUTCSeconds() };
};
