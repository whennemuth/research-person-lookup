import { BatchWriteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDbListStore, InMemoryListStore, StoredListSource, StoredOrg, StoredRole, inMemoryListStores, listTableNames } from '../../src/lists/ListStores';
import { refreshLists } from '../../src/lists/Refresh';
import { once } from '../../src/platform/Once';
import { StaticListSource } from '../../src/services/offline/OfflineSources';
import { SAMPLE_ORGS, SAMPLE_ROLES } from '../../src/services/offline/SamplePeople';
import { OrgEntry } from '../../src/search/Lists';

const unit = (id: string, parent?: string): OrgEntry => ({
  id, hrn: `hrn:hrs:orgs:${id}`, name: `Unit ${id}`, ...(parent ? { parentHrn: `hrn:hrs:orgs:${parent}` } : {}), active: true
});
const role = (key: string) => ({ hrn: `hrn:hrs:lists:roles/${key}`, name: `Role ${key}` });
const at = (iso: string) => () => new Date(iso);

describe('the refresh', () => {
  it('writes every unit and role with the refresh\'s time, and the search reads them back without it', async () => {
    const stores = inMemoryListStores();
    const result = await refreshLists({ source: new StaticListSource(SAMPLE_ORGS, SAMPLE_ROLES), stores, now: at('2026-12-06T05:00:00Z') });
    expect(result).toEqual({
      refreshedAt: '2026-12-06T05:00:00.000Z',
      orgs: { read: SAMPLE_ORGS.length, written: SAMPLE_ORGS.length, deleted: 0, duplicates: 0 },
      roles: { read: SAMPLE_ROLES.length, written: SAMPLE_ROLES.length, deleted: 0, duplicates: 0 }
    });
    expect((await stores.orgs.all()).every(org => org.refreshedAt === '2026-12-06T05:00:00.000Z')).toBe(true);
    const source = new StoredListSource(stores);
    expect((await source.orgs()).sort((a, b) => a.id.localeCompare(b.id))).toEqual([...SAMPLE_ORGS].sort((a, b) => a.id.localeCompare(b.id)));
    expect(await source.roles()).toEqual(expect.arrayContaining(SAMPLE_ROLES));
  });

  it('deletes what this refresh didn\'t see, updates what changed, and keeps the first of a repeated key', async () => {
    const stores = inMemoryListStores();
    await refreshLists({ source: new StaticListSource([unit('1'), unit('2', '1'), unit('3', '1')], [role('a'), role('b')]), stores });
    const renamed = { ...unit('2', '1'), name: 'Renamed' };
    const result = await refreshLists({
      source: new StaticListSource([unit('1'), renamed, unit('4', '1'), { ...unit('4'), name: 'Second 4' }], [role('a'), role('b')]),
      stores,
      now: at('2026-12-07T05:00:00Z')
    });
    expect(result.orgs).toEqual({ read: 4, written: 3, deleted: 1, duplicates: 1 });
    const orgs = new Map((await stores.orgs.all()).map(org => [org.id, org]));
    expect([...orgs.keys()].sort()).toEqual(['1', '2', '4']);
    expect(orgs.get('2')).toMatchObject({ name: 'Renamed', refreshedAt: '2026-12-07T05:00:00.000Z' });
    expect(orgs.get('4')!.name).toBe('Unit 4');
  });

  it('leaves both tables as they were when either list can\'t be read', async () => {
    const stores = inMemoryListStores();
    await refreshLists({ source: new StaticListSource([unit('1')], [role('a')]), stores });
    const failing = { orgs: async () => [unit('9')], roles: async () => { throw new Error('Huron answered HTTP 503'); } };
    await expect(refreshLists({ source: failing, stores })).rejects.toThrow('HTTP 503');
    expect((await stores.orgs.all()).map(org => org.id)).toEqual(['1']);
  });

  it('refuses to empty a table, or to delete more than half of it', async () => {
    const stores = inMemoryListStores();
    await refreshLists({ source: new StaticListSource(['1', '2', '3', '4'].map(id => unit(id)), [role('a')]), stores });
    await expect(refreshLists({ source: new StaticListSource([], [role('a')]), stores })).rejects.toThrow(/gave no units/);
    await expect(refreshLists({ source: new StaticListSource([unit('1')], [role('a')]), stores }))
      .rejects.toThrow(/gave 1 units and the table holds 4: deleting 3/);
    expect(await stores.orgs.all()).toHaveLength(4);
    // Half may go; and a larger reorganization passes with a higher limit
    expect((await refreshLists({ source: new StaticListSource([unit('1'), unit('2')], [role('a')]), stores })).orgs.deleted).toBe(2);
    expect((await refreshLists({ source: new StaticListSource([unit('5')], [role('a')]), stores, maxDeleteShare: 1 })).orgs.deleted).toBe(2);
  });
});

describe('the stored list source', () => {
  it('fills the tables before its first read, and again only after a failed fill', async () => {
    const stores = inMemoryListStores();
    let fills = 0;
    const fill = jest.fn(async () => {
      if (++fills === 1) {
        throw new Error('first fill fails');
      }
      await stores.orgs.putAll([{ ...unit('1'), refreshedAt: 'now' }]);
    });
    const source = new StoredListSource(stores, once(fill));
    await expect(source.orgs()).rejects.toThrow('first fill fails');
    expect(await source.orgs()).toEqual([unit('1')]);
    await source.roles();
    expect(fill).toHaveBeenCalledTimes(2);
  });
});

describe('the DynamoDB list store', () => {
  const page = (items: object[], last?: object) => ({ Items: items, ...(last ? { LastEvaluatedKey: last } : {}) });

  it('scans every page of the table', async () => {
    const send = jest.fn()
      .mockResolvedValueOnce(page([{ id: '1' }], { id: '1' }))
      .mockResolvedValueOnce(page([{ id: '2' }]));
    const store = new DynamoDbListStore<StoredOrg>('orgs-table', 'id', { send } as any);
    expect((await store.all()).map(org => org.id)).toEqual(['1', '2']);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ScanCommand);
    expect(send.mock.calls[1][0].input).toEqual({ TableName: 'orgs-table', ExclusiveStartKey: { id: '1' } });
  });

  it('writes in batches of 25, sending unprocessed writes again', async () => {
    const roles: StoredRole[] = Array.from({ length: 30 }, (_, i) => ({ ...role(`${i}`), refreshedAt: 'now' }));
    const send = jest.fn()
      .mockResolvedValueOnce({ UnprocessedItems: { 'roles-table': [{ PutRequest: { Item: roles[3] } }] } })
      .mockResolvedValue({});
    const pause = jest.fn(async () => undefined);
    const store = new DynamoDbListStore<StoredRole>('roles-table', 'hrn', { send } as any, pause);
    await store.putAll(roles);
    const batches = send.mock.calls.map(([command]) => command as BatchWriteCommand);
    expect(batches.map(batch => batch.input.RequestItems!['roles-table'].length)).toEqual([25, 1, 5]);
    expect(pause).toHaveBeenCalledTimes(1);
    await store.deleteKeys(['hrn:hrs:lists:roles/1']);
    expect(send.mock.calls[3][0].input.RequestItems['roles-table']).toEqual([{ DeleteRequest: { Key: { hrn: 'hrn:hrs:lists:roles/1' } } }]);
  });

  it('fails when writes stay unprocessed', async () => {
    const send = jest.fn().mockResolvedValue({ UnprocessedItems: { t: [{ DeleteRequest: { Key: { id: '1' } } }] } });
    const store = new DynamoDbListStore<StoredOrg>('t', 'id', { send } as any, async () => undefined);
    await expect(store.deleteKeys(['1'])).rejects.toThrow('t: 1 writes still unprocessed after 8 attempts');
  });

  it('takes the tables\' names from ORGS_TABLE and ROLES_TABLE', () => {
    const saved = { ...process.env };
    try {
      delete process.env.ORGS_TABLE;
      process.env.ROLES_TABLE = 'r';
      expect(() => listTableNames()).toThrow('ORGS_TABLE is not set');
      process.env.ORGS_TABLE = 'o';
      expect(listTableNames()).toEqual({ orgs: 'o', roles: 'r' });
    } finally {
      process.env = saved;
    }
  });

  it('keeps entries apart from the copies the in-memory store holds', async () => {
    const store = new InMemoryListStore<StoredOrg>('id');
    const entry = { ...unit('1'), refreshedAt: 'now' };
    await store.putAll([entry]);
    entry.name = 'changed';
    (await store.all())[0].name = 'changed too';
    expect((await store.all())[0].name).toBe('Unit 1');
  });
});
