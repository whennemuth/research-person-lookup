import { ListSource, Lists, OrgEntry, OrgIndex } from '../../src/search/Lists';

const unit = (id: string): OrgEntry => ({ id, hrn: `hrn:hrs:orgs:${id}`, name: `Unit ${id}` });

/** A source whose units are whatever `units` holds when asked, or a failure */
const sourceOf = (state: { units: OrgEntry[] | Error }) => {
  const source: ListSource = {
    orgs: jest.fn(async () => {
      if (state.units instanceof Error) {
        throw state.units;
      }
      return state.units;
    }),
    roles: jest.fn(async () => [])
  };
  return source;
};

describe('the lists', () => {
  afterEach(() => jest.restoreAllMocks());

  it('read each list once, however many ask at once', async () => {
    const source = sourceOf({ units: [unit('1')] });
    const lists = new Lists(source);
    const [a, b] = await Promise.all([lists.orgs(), lists.orgs()]);
    expect(a).toBe(b);
    expect(await lists.orgs()).toBe(a);
    expect(source.orgs).toHaveBeenCalledTimes(1);
  });

  it('read a list again once older than the maximum age', async () => {
    let clock = 0;
    const state: { units: OrgEntry[] | Error } = { units: [unit('1')] };
    const source = sourceOf(state);
    const lists = new Lists(source, { maxAgeMs: 1000, now: () => clock });
    const first = await lists.orgs();
    clock = 999;
    expect(await lists.orgs()).toBe(first);
    state.units = [unit('1'), unit('2')];
    clock = 1000;
    expect((await lists.orgs()).entries).toHaveLength(2);
    expect(source.orgs).toHaveBeenCalledTimes(2);
  });

  it('keep the list read before when reading it again fails, and try again after another maximum age', async () => {
    let clock = 0;
    const state: { units: OrgEntry[] | Error } = { units: [unit('1')] };
    const source = sourceOf(state);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lists = new Lists(source, { maxAgeMs: 1000, now: () => clock });
    const first = await lists.orgs();
    state.units = new Error('table unreadable');
    clock = 1500;
    expect(await lists.orgs()).toBe(first);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('table unreadable'));
    clock = 2000;
    expect(await lists.orgs()).toBe(first);
    expect(source.orgs).toHaveBeenCalledTimes(2);
  });

  it('fail a first read, and try it again on the next use', async () => {
    const state: { units: OrgEntry[] | Error } = { units: new Error('no table') };
    const lists = new Lists(sourceOf(state));
    await expect(lists.orgs()).rejects.toThrow('no table');
    state.units = [unit('1')];
    expect((await lists.orgs()).entries).toEqual([unit('1')]);
  });

  it('tag a list by its entries, in any order', () => {
    const tag = new OrgIndex([unit('1'), unit('2')]).etag;
    expect(tag).toMatch(/^"[\w-]{27}"$/);
    expect(new OrgIndex([unit('2'), unit('1')]).etag).toBe(tag);
    expect(new OrgIndex([unit('1'), { ...unit('2'), name: 'Renamed' }]).etag).not.toBe(tag);
  });
});
