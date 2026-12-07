/**
 * The org and role tables: Huron's units and roles as the last refresh (Refresh.ts) found them. The search reads them
 * through StoredListSource instead of reading Huron's whole unit list (about 10 seconds) on its first use, and the
 * picklists are served from them (/api/orgs, /api/roles).
 *
 * They hold no person data: unit codes, names and HRNs, and role names.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ListSource, OrgEntry, RoleEntry } from '../search/Lists';

/** When the refresh that wrote it ran */
type Refreshed = { refreshedAt: string };

/** A row of the orgs table: partition key `id`, the unit's BU code (its Huron sourceIdentifier) */
export type StoredOrg = OrgEntry & Refreshed;

/** A row of the roles table: partition key `hrn` */
export type StoredRole = RoleEntry & Refreshed;

/** A table of one kind of entry, keyed by one of its fields, read and written whole */
export interface ListStore<T> {
  /** The field holding each entry's key */
  readonly keyField: keyof T & string;
  /** Every entry */
  all(): Promise<T[]>;
  /** Write these entries, replacing any with the same key */
  putAll(entries: T[]): Promise<void>;
  /** Remove the entries with these keys */
  deleteKeys(keys: string[]): Promise<void>;
}

export type ListStores = { orgs: ListStore<StoredOrg>; roles: ListStore<StoredRole> };

export const ORG_KEY = 'id';
export const ROLE_KEY = 'hrn';

/** Offline runs and tests: kept in memory for the life of the process */
export class InMemoryListStore<T extends object> implements ListStore<T> {
  private readonly entries = new Map<string, T>();

  constructor(readonly keyField: keyof T & string) {}

  async all(): Promise<T[]> {
    return [...this.entries.values()].map(entry => structuredClone(entry));
  }

  async putAll(entries: T[]): Promise<void> {
    entries.forEach(entry => this.entries.set(String(entry[this.keyField]), structuredClone(entry)));
  }

  async deleteKeys(keys: string[]): Promise<void> {
    keys.forEach(key => this.entries.delete(key));
  }
}

export const inMemoryListStores = (): ListStores => ({
  orgs: new InMemoryListStore<StoredOrg>(ORG_KEY),
  roles: new InMemoryListStore<StoredRole>(ROLE_KEY)
});

/** DynamoDB takes at most 25 writes in a batch */
const BATCH_SIZE = 25;
/** How often a batch's unprocessed writes (throttling) are sent again before the write fails */
const BATCH_ATTEMPTS = 8;

type WriteRequest = { PutRequest: { Item: Record<string, unknown> } } | { DeleteRequest: { Key: Record<string, unknown> } };

/** What the store needs of a DynamoDB document client (tests stand in for it) */
export type DocumentClient = Pick<DynamoDBDocumentClient, 'send'>;

/** A table in DynamoDB, scanned whole and written in batches */
export class DynamoDbListStore<T extends object> implements ListStore<T> {
  constructor(
    readonly tableName: string,
    readonly keyField: keyof T & string,
    private readonly client: DocumentClient,
    private readonly pause: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
  ) {}

  async all(): Promise<T[]> {
    const entries: T[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(new ScanCommand({ TableName: this.tableName, ExclusiveStartKey }));
      entries.push(...(result.Items ?? []) as T[]);
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return entries;
  }

  async putAll(entries: T[]): Promise<void> {
    await this.write(entries.map(entry => ({ PutRequest: { Item: entry as Record<string, unknown> } })));
  }

  async deleteKeys(keys: string[]): Promise<void> {
    await this.write(keys.map(key => ({ DeleteRequest: { Key: { [this.keyField]: key } } })));
  }

  private async write(requests: WriteRequest[]): Promise<void> {
    for (let start = 0; start < requests.length; start += BATCH_SIZE) {
      let pending = requests.slice(start, start + BATCH_SIZE);
      for (let attempt = 1; pending.length; attempt++) {
        if (attempt > BATCH_ATTEMPTS) {
          throw new Error(`${this.tableName}: ${pending.length} writes still unprocessed after ${BATCH_ATTEMPTS} attempts`);
        }
        if (attempt > 1) {
          await this.pause(Math.min(100 * 2 ** (attempt - 2), 5000));
        }
        const result = await this.client.send(new BatchWriteCommand({ RequestItems: { [this.tableName]: pending } }));
        pending = (result.UnprocessedItems?.[this.tableName] ?? []) as WriteRequest[];
      }
    }
  }
}

/** The tables' names, which the stack sets on its Lambdas (Phase 7) */
export const ORGS_TABLE = 'ORGS_TABLE';
export const ROLES_TABLE = 'ROLES_TABLE';

export const listTableNames = (): { orgs: string; roles: string } => {
  const orgs = process.env[ORGS_TABLE];
  const roles = process.env[ROLES_TABLE];
  if (!orgs || !roles) {
    throw new Error(`The org and role tables are named by ${ORGS_TABLE} and ${ROLES_TABLE}, and ` +
      `${[!orgs && ORGS_TABLE, !roles && ROLES_TABLE].filter(Boolean).join(' and ')} is not set`);
  }
  return { orgs, roles };
};

export const dynamoDbListStores = (names: { orgs: string; roles: string } = listTableNames(), region?: string): ListStores => {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient(region ? { region } : {}), {
    marshallOptions: { removeUndefinedValues: true }
  });
  return {
    orgs: new DynamoDbListStore<StoredOrg>(names.orgs, ORG_KEY, client),
    roles: new DynamoDbListStore<StoredRole>(names.roles, ROLE_KEY, client)
  };
};

const withoutStamp = <T extends Refreshed>({ refreshedAt, ...entry }: T): Omit<T, 'refreshedAt'> => entry;

/**
 * The search's units and roles, read from the tables. `fill`, when given, runs once before the first read and again
 * after a failure: a local run fills its in-memory tables with a refresh, where deployed the refresh Lambda does.
 */
export class StoredListSource implements ListSource {
  constructor(private readonly stores: ListStores, private readonly fill?: () => Promise<unknown>) {}

  async orgs(): Promise<OrgEntry[]> {
    await this.fill?.();
    return (await this.stores.orgs.all()).map(withoutStamp);
  }

  async roles(): Promise<RoleEntry[]> {
    await this.fill?.();
    return (await this.stores.roles.all()).map(withoutStamp);
  }
}
