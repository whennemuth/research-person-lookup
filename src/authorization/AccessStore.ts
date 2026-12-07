/**
 * Who holds which of the service's roles: the access table. Adapted from the fargate dashboard's
 * RoleAssignmentStore.ts (integration-huron-person-fargate/dashboard/src/authorization/), with one item per person
 * (`principal`, `roles`, `assignedBy`, `assignedAt`) and no sign-in profiles: it keeps the people who use the service
 * by their buPrincipal alone.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

/** One person's roles, and who last changed them and when */
export type Assignment = { principal: string; roles: string[]; assignedBy: string; assignedAt: string };

/** What a change of a person's roles did */
export type RoleChange = { added: string[]; removed: string[]; roles: string[] };

export interface AccessStore {
  /** The person's roles, sorted; none for someone without an assignment */
  getRoles(principal: string): Promise<string[]>;
  /** The person's assignment, if they hold a role */
  getAssignment(principal: string): Promise<Assignment | undefined>;
  /** Replace the person's roles with these; none removes the person */
  setRoles(principal: string, roles: string[], assignedBy: string): Promise<RoleChange>;
  /** Everyone with a role, sorted by principal. Human-scale, so one list, not pages. */
  list(): Promise<Assignment[]>;
  /** Who holds the role */
  holdersOf(role: string): Promise<string[]>;
}

const requireKey = (principal: string): string => {
  if (!principal) {
    throw new Error('A buPrincipal is required');
  }
  return principal;
};

const roleChange = (current: string[], wanted: string[]): RoleChange => {
  const roles = [...new Set(wanted)].sort();
  return { added: roles.filter(role => !current.includes(role)), removed: current.filter(role => !roles.includes(role)), roles };
};

/** Offline runs and tests: kept in memory for the life of the process */
export class InMemoryAccessStore implements AccessStore {
  private readonly assignments = new Map<string, Assignment>();

  /** Seeded with some people's roles, assigned by `seed` (the sample users, and the local user's USER_ROLES) */
  constructor(seed: { [principal: string]: string[] } = {}, private readonly now: () => Date = () => new Date()) {
    for (const [principal, roles] of Object.entries(seed)) {
      if (roles.length) {
        this.assignments.set(principal, { principal, roles: [...new Set(roles)].sort(), assignedBy: 'seed', assignedAt: this.now().toISOString() });
      }
    }
  }

  async getRoles(principal: string): Promise<string[]> {
    return [...(this.assignments.get(principal)?.roles ?? [])];
  }

  async getAssignment(principal: string): Promise<Assignment | undefined> {
    const assignment = this.assignments.get(principal);
    return assignment && structuredClone(assignment);
  }

  async setRoles(principal: string, roles: string[], assignedBy: string): Promise<RoleChange> {
    const change = roleChange(await this.getRoles(requireKey(principal)), roles);
    if (change.roles.length) {
      this.assignments.set(principal, { principal, roles: change.roles, assignedBy, assignedAt: this.now().toISOString() });
    } else {
      this.assignments.delete(principal);
    }
    return change;
  }

  async list(): Promise<Assignment[]> {
    return [...this.assignments.values()].sort((a, b) => a.principal.localeCompare(b.principal)).map(a => structuredClone(a));
  }

  async holdersOf(role: string): Promise<string[]> {
    return (await this.list()).filter(assignment => assignment.roles.includes(role)).map(assignment => assignment.principal);
  }
}

/** The access table's name, which the stack sets on the UI and API Lambdas (Phase 7) */
export const ACCESS_TABLE = 'ACCESS_TABLE';

/** What the store needs of a DynamoDB document client (tests stand in for it) */
export type DocumentClient = Pick<DynamoDBDocumentClient, 'send'>;

/** The access table: partition key `principal`, one item per person holding a role */
export class DynamoDbAccessStore implements AccessStore {
  constructor(readonly tableName: string, private readonly client: DocumentClient, private readonly now: () => Date = () => new Date()) {}

  static fromEnvironment(region?: string): DynamoDbAccessStore {
    const tableName = process.env[ACCESS_TABLE];
    if (!tableName) {
      throw new Error(`The access table is named by ${ACCESS_TABLE}, which is not set`);
    }
    return new DynamoDbAccessStore(tableName, DynamoDBDocumentClient.from(new DynamoDBClient(region ? { region } : {})));
  }

  async getRoles(principal: string): Promise<string[]> {
    return (await this.getAssignment(principal))?.roles ?? [];
  }

  async getAssignment(principal: string): Promise<Assignment | undefined> {
    const result = await this.client.send(new GetCommand({
      TableName: this.tableName, Key: { principal: requireKey(principal) }, ConsistentRead: true
    }));
    return result.Item ? DynamoDbAccessStore.assignmentOf(result.Item) : undefined;
  }

  async setRoles(principal: string, roles: string[], assignedBy: string): Promise<RoleChange> {
    const change = roleChange(await this.getRoles(requireKey(principal)), roles);
    if (change.roles.length) {
      await this.client.send(new PutCommand({
        TableName: this.tableName,
        Item: { principal, roles: change.roles, assignedBy, assignedAt: this.now().toISOString() }
      }));
    } else {
      await this.client.send(new DeleteCommand({ TableName: this.tableName, Key: { principal } }));
    }
    return change;
  }

  async list(): Promise<Assignment[]> {
    const assignments: Assignment[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(new ScanCommand({ TableName: this.tableName, ExclusiveStartKey }));
      assignments.push(...(result.Items ?? []).map(DynamoDbAccessStore.assignmentOf));
      ExclusiveStartKey = result.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return assignments.filter(assignment => assignment.roles.length).sort((a, b) => a.principal.localeCompare(b.principal));
  }

  async holdersOf(role: string): Promise<string[]> {
    return (await this.list()).filter(assignment => assignment.roles.includes(role)).map(assignment => assignment.principal);
  }

  private static assignmentOf(item: Record<string, any>): Assignment {
    return {
      principal: item.principal,
      roles: [...(item.roles ?? [])].sort(),
      assignedBy: item.assignedBy ?? '',
      assignedAt: item.assignedAt ?? ''
    };
  }
}

/**
 * A harness (LOOKUP_ACCESS) over a deployed landscape's access table: how the first Admin is seeded after the first
 * deploy, as the dashboard's DASHBOARD_ROLE_ASSIGNMENTS does.
 *
 *   npx tsx src/authorization/AccessStore.ts
 *
 * with, in .env (see example-env.md):
 *   LOOKUP_ACCESS_TASK        list (the default) or set
 *   LOOKUP_ACCESS_LANDSCAPE   the landscape: its context file names the stack, so the table, and the region
 *   LOOKUP_ACCESS_PRINCIPAL   set: the person's buPrincipal
 *   LOOKUP_ACCESS_ROLES       set: comma-delimited roles (a role another chosen role includes is dropped), or none
 *
 * Unlike the administration tab it doesn't refuse to remove the last Admin: it is the way back in.
 */
if (require.main === module) {
  (async () => {
    require('dotenv').config({ quiet: true });
    const { TestEnvironment } = require('integration-core') as typeof import('integration-core');
    const testEnvironment = TestEnvironment('LOOKUP_ACCESS');
    ['TASK', 'LANDSCAPE', 'PRINCIPAL', 'ROLES'].forEach(testEnvironment.getVarOrEmptyString);
    const { TASK = 'list', LANDSCAPE = '', PRINCIPAL = '', ROLES: ROLE_LIST = '' } = process.env;

    const { loadContext } = require('../../context/loadContext') as typeof import('../../context/loadContext');
    const { stackName } = require('../../lib/StackName') as typeof import('../../lib/StackName');
    const { tableName } = require('../../lib/ResourceNames') as typeof import('../../lib/ResourceNames');
    const { ROLES, pruneCoveredRoles } = require('./Roles') as typeof import('./Roles');
    if (!LANDSCAPE) {
      throw new Error('Set LOOKUP_ACCESS_LANDSCAPE: its context file names the stack');
    }
    const { context, example } = loadContext(LANDSCAPE);
    if (example) {
      throw new Error(`No context file for the ${LANDSCAPE} landscape (context/${LANDSCAPE}.context.json)`);
    }
    const table = tableName(stackName(context), 'access');
    const store = new DynamoDbAccessStore(table, DynamoDBDocumentClient.from(new DynamoDBClient({ region: context.REGION })));
    console.log(`The access table ${table} (${context.REGION})`);

    if (TASK === 'set') {
      const principal = PRINCIPAL.trim().toLowerCase();
      if (!principal) {
        throw new Error('Set LOOKUP_ACCESS_PRINCIPAL to the person\'s buPrincipal');
      }
      const wanted = ROLE_LIST.split(',').map(role => role.trim()).filter(role => role && role !== 'none');
      const known = ROLES.map(role => role.name);
      const unknown = wanted.filter(role => !known.includes(role));
      if (unknown.length) {
        throw new Error(`No such role: ${unknown.join(', ')} (the roles: ${known.join(', ')})`);
      }
      const change = await store.setRoles(principal, pruneCoveredRoles(wanted).kept, 'harness');
      console.log(JSON.stringify({ principal, ...change }, null, 2));
    } else if (TASK === 'list') {
      console.log(JSON.stringify(await store.list(), null, 2));
    } else {
      throw new Error(`Unknown LOOKUP_ACCESS_TASK ${TASK}: list or set`);
    }
  })().catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
    process.exit(1);
  });
}
