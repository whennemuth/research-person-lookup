import { DeleteCommand, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDbAccessStore, InMemoryAccessStore } from '../../src/authorization/AccessStore';
import { Gate, PREFIXES, ROUTES, permissionFor } from '../../src/authorization/Gate';
import { ACTIONS, ROLES, actionsOf, pruneCoveredRoles } from '../../src/authorization/Roles';
import { Principal } from '../../src/platform/authorization/Principal';

const at = (iso: string) => () => new Date(iso);

describe('the roles', () => {
  it('each cover the one below', () => {
    expect(ROLES.map(role => role.name)).toEqual(['Searcher', 'ApiUser', 'Admin']);
    expect(actionsOf(['Searcher'])).toEqual(['people:search', 'lists:read']);
    expect(actionsOf(['ApiUser'])).toEqual(['people:search', 'lists:read', 'person:full', 'tokens:own']);
    expect(actionsOf(['Admin'])).toEqual([...ACTIONS]);
    expect(actionsOf(['Wizard'])).toEqual([]);
  });

  it('drop a role another chosen role covers, keeping names they don\'t know', () => {
    expect(pruneCoveredRoles(['Admin', 'Searcher', 'ApiUser'])).toEqual({
      kept: ['Admin'], pruned: [{ role: 'Searcher', coveredBy: 'Admin' }, { role: 'ApiUser', coveredBy: 'Admin' }]
    });
    expect(pruneCoveredRoles(['Searcher', 'Searcher', 'Wizard'])).toEqual({ kept: ['Searcher', 'Wizard'], pruned: [] });
  });
});

describe('the route permissions', () => {
  it('need sign-in only for pages and /api/me, an action for the rest, and close what isn\'t mapped', () => {
    expect(permissionFor('GET', '/')).toEqual({ kind: 'page' });
    expect(permissionFor('GET', '/anything')).toEqual({ kind: 'page' });
    expect(permissionFor('GET', '/api/me')).toEqual({ kind: 'signed-in' });
    expect(permissionFor('POST', '/api/search')).toEqual({ kind: 'action', action: 'people:search' });
    expect(permissionFor('HEAD', '/api/orgs')).toEqual({ kind: 'action', action: 'lists:read' });
    expect(permissionFor('PUT', '/api/access/daffy')).toEqual({ kind: 'action', action: 'access:admin' });
    expect(permissionFor('PUT', '/api/access/')).toEqual({ kind: 'unmapped' });
    expect(permissionFor('GET', '/api/search')).toEqual({ kind: 'method-not-allowed', allow: ['POST'] });
    expect(permissionFor('GET', '/api/nothing')).toEqual({ kind: 'unmapped' });
  });

  it('name only actions the service knows', () => {
    const actions = [...Object.values(ROUTES), ...PREFIXES.map(prefix => prefix.methods)]
      .flatMap(methods => Object.values(methods))
      .flatMap(permission => permission.kind === 'action' ? [permission.action] : []);
    actions.forEach(action => expect(ACTIONS).toContain(action));
  });
});

describe('the gate', () => {
  it('decides on the roles the service knows, ignoring others', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = new Gate(new InMemoryAccessStore({ daffy: ['Searcher', 'Wizard'] }), ROLES.map(role => role.name));
    const { access, refusal } = await gate.check('POST', '/api/search', Principal.of('daffy'));
    expect(refusal).toBeUndefined();
    expect(access.roles).toEqual(['Searcher']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Wizard'));
    expect((await gate.check('GET', '/api/access', Principal.of('daffy'))).refusal).toMatchObject({ status: 403 });
    warn.mockRestore();
  });
});

describe('the in-memory access store', () => {
  it('keeps one assignment a person, and forgets someone left with no role', async () => {
    const store = new InMemoryAccessStore({ bugs: ['Admin'], elmer: [] }, at('2026-12-07T10:00:00Z'));
    expect(await store.list()).toEqual([{ principal: 'bugs', roles: ['Admin'], assignedBy: 'seed', assignedAt: '2026-12-07T10:00:00.000Z' }]);
    expect(await store.setRoles('daffy', ['Searcher', 'Searcher'], 'bugs')).toEqual({ added: ['Searcher'], removed: [], roles: ['Searcher'] });
    expect(await store.setRoles('daffy', ['ApiUser'], 'bugs')).toEqual({ added: ['ApiUser'], removed: ['Searcher'], roles: ['ApiUser'] });
    expect(await store.holdersOf('ApiUser')).toEqual(['daffy']);
    await store.setRoles('daffy', [], 'bugs');
    expect(await store.getAssignment('daffy')).toBeUndefined();
    await expect(store.setRoles('', ['Admin'], 'bugs')).rejects.toThrow('A buPrincipal is required');
  });
});

describe('the DynamoDB access store', () => {
  it('reads and writes one item a person, and deletes it when no role is left', async () => {
    const send = jest.fn()
      .mockResolvedValueOnce({ Item: { principal: 'daffy', roles: ['Searcher'], assignedBy: 'bugs', assignedAt: 't' } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Item: { principal: 'daffy', roles: ['ApiUser'], assignedBy: 'bugs', assignedAt: 't' } })
      .mockResolvedValueOnce({});
    const store = new DynamoDbAccessStore('access-table', { send } as any, at('2026-12-07T10:00:00Z'));
    expect(await store.setRoles('daffy', ['ApiUser'], 'bugs')).toEqual({ added: ['ApiUser'], removed: ['Searcher'], roles: ['ApiUser'] });
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetCommand);
    expect(send.mock.calls[0][0].input).toEqual({ TableName: 'access-table', Key: { principal: 'daffy' }, ConsistentRead: true });
    expect(send.mock.calls[1][0]).toBeInstanceOf(PutCommand);
    expect(send.mock.calls[1][0].input.Item).toEqual({ principal: 'daffy', roles: ['ApiUser'], assignedBy: 'bugs', assignedAt: '2026-12-07T10:00:00.000Z' });
    await store.setRoles('daffy', [], 'bugs');
    expect(send.mock.calls[3][0]).toBeInstanceOf(DeleteCommand);
    expect(send.mock.calls[3][0].input).toEqual({ TableName: 'access-table', Key: { principal: 'daffy' } });
  });

  it('lists every page of the table, sorted, leaving out items without a role', async () => {
    const send = jest.fn()
      .mockResolvedValueOnce({ Items: [{ principal: 'porky', roles: ['ApiUser'] }], LastEvaluatedKey: { principal: 'porky' } })
      .mockResolvedValueOnce({ Items: [{ principal: 'bugs', roles: ['Admin'] }, { principal: 'gone', roles: [] }] });
    const store = new DynamoDbAccessStore('t', { send } as any);
    expect((await store.list()).map(assignment => assignment.principal)).toEqual(['bugs', 'porky']);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ScanCommand);
    expect(send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ principal: 'porky' });
  });

  it('is named by ACCESS_TABLE', () => {
    const saved = process.env.ACCESS_TABLE;
    delete process.env.ACCESS_TABLE;
    expect(() => DynamoDbAccessStore.fromEnvironment()).toThrow('ACCESS_TABLE, which is not set');
    process.env.ACCESS_TABLE = 'person-lookup-preview-access';
    expect(DynamoDbAccessStore.fromEnvironment('us-east-2').tableName).toBe('person-lookup-preview-access');
    saved === undefined ? delete process.env.ACCESS_TABLE : process.env.ACCESS_TABLE = saved;
  });
});
