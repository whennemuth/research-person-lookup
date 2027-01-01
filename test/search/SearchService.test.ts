import { HuronPerson } from 'integration-huron-person';
import { filterLength, filterParams } from '../../src/search/HuronQuery';
import { Lists } from '../../src/search/Lists';
import { CdmDisplayMapper } from '../../src/search/Records';
import { SearchCriteria } from '../../src/search/SearchCriteria';
import { Problem, SearchProblem } from '../../src/search/SearchProblem';
import { OnePerson, People, SearchOptions, SearchResult, SearchService, isOnePerson } from '../../src/search/SearchService';
import { CdmSource, HuronSource, SourceError } from '../../src/search/Sources';
import { InMemoryCdmSource, InMemoryHuronSource, StaticListSource } from '../../src/services/offline/OfflineSources';
import {
  CDM_ONLY_BUID, SAMPLE_CDM_RECORDS, SAMPLE_HURON_PEOPLE, SAMPLE_IDP_NAME, SAMPLE_ORGS, SAMPLE_ROLES, sampleBuid
} from '../../src/services/offline/SamplePeople';
import { ServiceProvider } from '../../src/services/ServiceProvider';

type Setup = {
  huron?: HuronSource;
  cdm?: CdmSource;
  cdmMapper?: () => Promise<CdmDisplayMapper>;
  limits?: { urlBudget?: number; timeMs?: number };
};

/** Criteria with the ones not given left at nothing: whole criteria are the callers' to make */
type Some = Partial<SearchCriteria>;
const criteria = (some: Some): SearchCriteria =>
  ({ roles: [], includeInactive: false, includeSubUnits: false, pageSize: 100, ...some });
const unit = (id: string): Some => ({ org: { id } });
const unitNamed = (name: string): Some => ({ org: { name } });

const make = (setup: Setup = {}) => {
  const huron = setup.huron ?? new InMemoryHuronSource(SAMPLE_HURON_PEOPLE);
  const service = new SearchService({
    cdm: setup.cdm ?? new InMemoryCdmSource(SAMPLE_CDM_RECORDS),
    huron,
    lists: new Lists(new StaticListSource(SAMPLE_ORGS, SAMPLE_ROLES)),
    cdmMapper: setup.cdmMapper ?? (async () => new CdmDisplayMapper({ currentTerms: [], idpName: SAMPLE_IDP_NAME })),
    limits: setup.limits
  });
  return {
    huron,
    service: {
      search: (some: Some, options: SearchOptions) => service.search(criteria(some), options),
      queries: (some: Some) => service.queries(criteria(some))
    }
  };
};

const searcher: SearchOptions = { fullRecords: false, ceiling: 2000 };
const fullRecords: SearchOptions = { fullRecords: true, ceiling: 2000 };

const one = (result: SearchResult): OnePerson => {
  expect(isOnePerson(result)).toBe(true);
  return result as OnePerson;
};
const people = (result: SearchResult): People => {
  expect(isOnePerson(result)).toBe(false);
  return result as People;
};
const names = (result: SearchResult): string[] => people(result).people.map(person => `${person.firstName} ${person.lastName}`).sort();

const problem = async (promise: Promise<unknown>): Promise<Problem> => {
  const error = await promise.then(() => undefined, caught => caught);
  expect(error).toBeInstanceOf(SearchProblem);
  return (error as SearchProblem).problem;
};

/** Every page of a search, following its cursors */
const allPages = async (service: ReturnType<typeof make>['service'], some: Some, options = searcher): Promise<People[]> => {
  const pages: People[] = [];
  let cursor: string | undefined;
  do {
    const page = people(await service.search({ ...some, ...(cursor ? { cursor } : {}) }, options));
    pages.push(page);
    cursor = page.cursor;
  } while (cursor && pages.length < 50);
  return pages;
};

describe('the search, rule 1: a BUID', () => {
  it('returns a person CDM knows, as the sync would map them, without asking Huron', async () => {
    const huron = new InMemoryHuronSource(SAMPLE_HURON_PEOPLE);
    const { service } = make({ huron });
    const result = one(await service.search({ sourceIdentifier: sampleBuid(1), lastName: 'Ignored' }, searcher));
    expect(result.source).toBe('cdm');
    expect(result.display).toEqual({
      sourceIdentifier: sampleBuid(1), firstName: 'Bugs', lastName: 'Bunny', email: 'bugs.bunny@acme.example',
      title: 'Professor of Slapstick', personType: 'employee',
      organization: { id: '10000011', name: 'Department of Slapstick', hrn: 'hrn:hrs:orgs:sample-10000011' },
      employer: { id: '10000011', name: 'Department of Slapstick', hrn: 'hrn:hrs:orgs:sample-10000011' }
    });
    expect(result.person).toBeUndefined();
    expect(huron.requests).toHaveLength(0);
  });

  it('adds the whole CDM record only for a caller allowed full records', async () => {
    const { service } = make();
    const result = one(await service.search({ sourceIdentifier: sampleBuid(1) }, fullRecords));
    expect(result.person).toMatchObject({ personid: sampleBuid(1), personBasic: expect.any(Object) });
  });

  it('names a unit the org table lacks by its code alone', async () => {
    const { service } = make();
    const result = one(await service.search({ sourceIdentifier: CDM_ONLY_BUID }, searcher));
    expect(result.display.organization).toEqual({ id: '10000099' });
  });

  it('asks Huron by sourceIdentifier when CDM has no such BUID', async () => {
    const { service } = make();
    const result = one(await service.search({ sourceIdentifier: sampleBuid(5) }, fullRecords));
    expect(result.source).toBe('huron');
    expect(result.display).toMatchObject({ firstName: 'Lola', personType: 'student', active: true, organization: { id: '10000011' } });
    expect(result.person).toMatchObject({ hrn: 'hrn:hrs:persons:sample-5', roles: expect.any(Array) });
  });

  it('leaves an inactive person out unless asked to include them', async () => {
    const { service } = make();
    expect(await service.search({ sourceIdentifier: sampleBuid(13) }, searcher)).toEqual({ people: [], total: 0, truncated: false });
    expect(one(await service.search({ sourceIdentifier: sampleBuid(13), includeInactive: true }, searcher)).display.active).toBe(false);
  });

  it('falls through to the other parameters when neither system knows the BUID', async () => {
    const { service } = make();
    expect(names(await service.search({ sourceIdentifier: 'U12345678', lastName: 'bunny' }, searcher)))
      .toEqual(['Babs Bunny', 'Bugs Bunny', 'Buster Bunny', 'Lola Bunny']);
  });

  it('finds no one when neither system knows the BUID and nothing else narrows the search', async () => {
    const { service } = make();
    expect(await service.search({ sourceIdentifier: 'U12345678', personType: 'student' }, searcher))
      .toEqual({ people: [], total: 0, truncated: false });
  });

  it('lists everyone Huron holds under one BUID, if there are several', async () => {
    const twins: HuronPerson[] = [SAMPLE_HURON_PEOPLE[2], { ...SAMPLE_HURON_PEOPLE[7], sourceIdentifier: SAMPLE_HURON_PEOPLE[2].sourceIdentifier }];
    const { service } = make({ huron: new InMemoryHuronSource(twins) });
    expect(names(await service.search({ sourceIdentifier: sampleBuid(3) }, searcher))).toEqual(['Petunia Pig', 'Porky Pig']);
  });
});

describe('the search, rule 2: Huron by the other parameters', () => {
  it('finds a whole email, ignoring case, and shows the one person found', async () => {
    const { service } = make();
    const searched = one(await service.search({ email: 'BUGS.BUNNY@acme.example' }, searcher));
    expect(searched).toMatchObject({ source: 'huron', display: { firstName: 'Bugs', secondaryUnit: { id: '10000031', name: 'Carrot Genomics Lab' } } });
    expect(searched.person).toBeUndefined();
  });

  it('answers several people with slim records, in name order, and their total', async () => {
    const { service } = make();
    const result = people(await service.search({ lastName: 'BUNNY' }, searcher));
    expect(result).toMatchObject({ total: 4, truncated: false });
    expect(result.cursor).toBeUndefined();
    expect(result.people[0]).toEqual({
      sourceIdentifier: sampleBuid(6), hrn: 'hrn:hrs:persons:sample-6', firstName: 'Babs', lastName: 'Bunny',
      email: 'babs.bunny@acme.example', title: 'Student', personType: 'student',
      organization: { id: '10000012', name: 'Department of Voice Acting', hrn: 'hrn:hrs:orgs:sample-10000012' }, active: true
    });
  });

  it('and-s the parameters', async () => {
    const { service } = make();
    expect(names(await service.search({ lastName: 'Bunny', personType: 'student' }, searcher))).toEqual(['Babs Bunny', 'Lola Bunny']);
    expect(one(await service.search({ firstName: 'lola', lastName: 'bunny' }, searcher)).display.firstName).toBe('Lola');
  });

  it('matches a unit in any of the three unit fields, by orgId or its whole name', async () => {
    const { service } = make();
    const expected = ['Bugs Bunny', 'Lola Bunny', 'Melissa Duck', 'Porky Pig'];
    expect(names(await service.search(unit('10000011'), searcher))).toEqual(expected);
    expect(names(await service.search(unitNamed('department of slapstick'), searcher))).toEqual(expected);
  });

  it('refuses a unit it does not know, or a name several units share', async () => {
    const { service } = make();
    expect(await problem(service.search(unitNamed('Nowhere'), searcher))).toEqual({ kind: 'unknownUnit', by: 'name' });
    expect(await problem(service.search(unit('404'), searcher))).toEqual({ kind: 'unknownUnit', by: 'id' });
    expect(await problem(service.search(unitNamed('Research Office'), searcher))).toEqual({ kind: 'ambiguousUnit', ids: ['10000013', '10000022'] });
  });

  it('with includeSubUnits, also matches the units below in the primary unit only', async () => {
    const { service } = make();
    // Bugs (secondary unit 10000031) and Wile (secondary 10000032) are below the unit only in other fields
    expect(names(await service.search({ ...unit('10000030'), includeSubUnits: true }, searcher)))
      .toEqual(['Petunia Pig', 'Sylvester Cat', 'Taz Devil']);
    expect(one(await service.search(unit('10000030'), searcher)).display.firstName).toBe('Petunia');
  });

  it('joins roles by or, by name or HRN, and refuses one it does not know', async () => {
    const { service } = make();
    const pis = ['Bugs Bunny', 'Daffy Duck', 'Elmer Fudd', 'Foghorn Leghorn', 'Marvin Martian', 'Melissa Duck'];
    expect(names(await service.search({ roles: ['principal investigator'] }, searcher))).toEqual(pis);
    expect(names(await service.search({ roles: ['hrn:hrs:lists:roles/pi', 'Grants Manager'] }, searcher)))
      .toEqual([...pis, 'Petunia Pig', 'Porky Pig'].sort());
    expect(names(await service.search({ roles: ['Principal Investigator'], ...unit('10000011') }, searcher))).toEqual(['Bugs Bunny', 'Melissa Duck']);
    expect(await problem(service.search({ roles: ['Principal Investigator', 'Wizard', 'Jester'] }, searcher)))
      .toEqual({ kind: 'unknownRoles', count: 2 });
  });

  it('searches employees by title, missing those with no title', async () => {
    const { service } = make();
    // Road Runner has no title; Buster is an affiliate
    expect(names(await service.search({ ...unit('10000040'), personType: 'employee' }, searcher))).toEqual(['Marvin Martian', 'Wile Coyote']);
    expect(one(await service.search({ ...unit('10000040'), personType: 'affiliate' }, searcher)).display)
      .toMatchObject({ firstName: 'Buster', personType: 'affiliate' });
  });

  it('leaves inactive people out unless asked', async () => {
    const { service } = make();
    expect(names(await service.search(unit('10000013'), searcher))).toEqual(['Elmer Fudd', 'Foghorn Leghorn', 'Prissy Hen']);
    expect(names(await service.search({ ...unit('10000013'), includeInactive: true }, searcher)))
      .toEqual(['Elmer Fudd', 'Foghorn Leghorn', 'Pepe Le Pew', 'Prissy Hen']);
  });

  it.each<[string, Some]>([
    ['several roles', { roles: ['Principal Investigator', 'Grants Manager'] }],
    ['a unit and several roles', { ...unit('10000011'), roles: ['Principal Investigator', 'Grants Manager'] }],
    ['a unit and those below it', { ...unit('10000001'), includeSubUnits: true, pageSize: 50 }],
    ['a unit and a person type', { ...unit('10000040'), personType: 'employee' }]
  ])('asked for inactive people too, still finds the active ones by %s', async (_, request) => {
    const { service } = make();
    const active = names(await service.search(request, searcher));
    expect(active.length).toBeGreaterThan(1);
    expect(names(await service.search({ ...request, includeInactive: true }, searcher))).toEqual(expect.arrayContaining(active));
  });

  it('asks for inactive people in each request of a split search', async () => {
    const huron = new InMemoryHuronSource(SAMPLE_HURON_PEOPLE);
    const { service } = make({ huron, limits: { urlBudget: 150 } });
    const pages = await allPages(service, { ...unit('10000013'), includeInactive: true });
    expect(pages.flatMap(page => page.people.map(person => person.lastName))).toContain('Le Pew');
    expect(huron.requests.length).toBeGreaterThan(1);
    huron.requests.forEach(request => expect(request).toContain('includeInactive'));
  });

  it('pages with a cursor until everyone is served once', async () => {
    const { service } = make();
    const pages = await allPages(service, { ...unit('10000001'), includeSubUnits: true, pageSize: 5 });
    expect(pages.map(page => page.people.length)).toEqual([5, 5, 5, 5, 2]);
    expect(pages.every(page => page.total === 22 && !page.truncated)).toBe(true);
    const hrns = pages.flatMap(page => page.people.map(person => person.hrn));
    expect(new Set(hrns).size).toBe(22);
    expect(pages[4].cursor).toBeUndefined();
  });

  it('refuses a cursor sent with other parameters, or one it never gave', async () => {
    const { service } = make();
    const first = people(await service.search({ lastName: 'Bunny', pageSize: 2 }, searcher));
    expect(await problem(service.search({ lastName: 'Duck', pageSize: 2, cursor: first.cursor }, searcher))).toEqual({ kind: 'otherSearchsCursor' });
    expect(await problem(service.search({ lastName: 'Bunny', pageSize: 3, cursor: first.cursor }, searcher))).toEqual({ kind: 'otherSearchsCursor' });
    expect(await problem(service.search({ lastName: 'Bunny', cursor: 'not-a-cursor' }, searcher))).toEqual({ kind: 'malformedCursor' });
    expect(await problem(service.search({ sourceIdentifier: sampleBuid(1), cursor: first.cursor }, searcher))).toEqual({ kind: 'noNextPage' });
  });

  it('stops at the ceiling, saying the search matches more', async () => {
    const { service } = make();
    const pages = await allPages(service, { ...unit('10000001'), includeSubUnits: true, pageSize: 5 }, { ...searcher, ceiling: 7 });
    expect(pages.map(page => page.people.length)).toEqual([5, 2]);
    expect(pages.every(page => page.truncated)).toBe(true);
  });

  it('splits a search too long for one Huron request, and serves the same people', async () => {
    const huron = new InMemoryHuronSource(SAMPLE_HURON_PEOPLE);
    const { service } = make({ huron, limits: { urlBudget: 400 } });
    const body = { ...unit('10000001'), includeSubUnits: true, roles: ['Principal Investigator', 'Grants Manager', 'Department Administrator'], pageSize: 3 };
    const queries = await service.queries(body);
    expect(queries.length).toBeGreaterThan(1);
    queries.forEach(query => expect(filterLength(query)).toBeLessThanOrEqual(400));

    const pages = await allPages(service, body);
    expect(pages.every(page => page.total === undefined)).toBe(true);
    const split = pages.flatMap(page => page.people.map(person => `${person.firstName} ${person.lastName}`));
    // The same people, worked out from the sample records
    const below = new Set(['10000001'].map(id => SAMPLE_ORGS.find(org => org.id === id)!.hrn));
    const given = [...below][0];
    for (let size = 0; size !== below.size;) {
      size = below.size;
      SAMPLE_ORGS.filter(org => org.parentHrn && below.has(org.parentHrn)).forEach(org => below.add(org.hrn));
    }
    const roles = SAMPLE_ROLES.filter(role => body.roles.includes(role.name)).map(role => role.hrn);
    expect(roles).toHaveLength(3);
    const expected = SAMPLE_HURON_PEOPLE
      .filter(person => person.active !== false && person.roles?.some(role => roles.includes(role.hrn)))
      .filter(person => below.has(person.organization?.hrn ?? '') || [person.secondaryUnit?.hrn, person.additionalUnit?.hrn].includes(given))
      .map(person => `${person.firstName} ${person.lastName}`);
    expect(expected.length).toBeGreaterThan(5);
    expect([...new Set(split)].sort()).toEqual(expected.sort());
    expect(split.length).toBeGreaterThanOrEqual(new Set(split).size);
    expect(pages.slice(0, -1).every(page => page.people.length > 0)).toBe(true);
    expect(huron.requests.length).toBeGreaterThan(1);
  });

  it('distributes a unit over its three fields and the roles: a query a role, each of 3 groups', async () => {
    const { service } = make();
    const queries = await service.queries({ ...unit('10000011'), roles: ['Principal Investigator', 'Grants Manager'], lastName: 'Duck' });
    expect(queries.map(query => query.length)).toEqual([3, 3]);
    queries.forEach(query => expect(filterParams(query).filter(([name]) => name.includes('!lastName!'))).toHaveLength(3));
  });

  it('lists a unit with those below it by id, as Huron counts only the last of a list of HRNs', async () => {
    const { service } = make();
    const [query, ...more] = await service.queries({ ...unit('10000030'), includeSubUnits: true });
    expect(more).toEqual([]);
    expect(query.map(([{ field, op }]) => [field, op])).toEqual([['organization.id', 'in'], ['secondaryUnit.hrn', 'eq'], ['additionalUnit.hrn', 'eq']]);
    expect(query[0][0].value.split(',')).toEqual(expect.arrayContaining(['10000030', '10000031', '10000032']));
  });
});

describe('the search when a source fails', () => {
  it('says so, naming the source and its status but never the search', async () => {
    const failing: HuronSource = {
      search: async () => { throw new SourceError('huron', 500, 'Huron answered HTTP 500'); },
      byHrn: async () => undefined
    };
    const { service } = make({ huron: failing });
    expect(await problem(service.search({ lastName: 'Bunny', email: 'bugs.bunny@acme.example' }, searcher)))
      .toEqual({ kind: 'sourceFailed', source: 'huron', status: 500 });

    const cdm: CdmSource = { byBuid: async () => { throw new Error('socket hang up'); } };
    expect(await problem(make({ cdm }).service.search({ sourceIdentifier: sampleBuid(1) }, searcher)))
      .toEqual({ kind: 'sourceFailed', source: 'cdm', status: undefined });
  });

  it('says so when the current terms can\'t be read, as they come from CDM', async () => {
    const { service } = make({ cdmMapper: async () => { throw new Error('Request failed with status code 500'); } });
    expect(await problem(service.search({ sourceIdentifier: sampleBuid(1) }, searcher))).toEqual({ kind: 'sourceFailed', source: 'cdm' });
  });

  it('gives up on a source that doesn\'t answer in the search\'s time, naming it', async () => {
    const never = () => new Promise<never>(() => undefined);
    const limits = { timeMs: 30 };
    const byBuid = { sourceIdentifier: sampleBuid(1) };
    const failures = [
      problem(make({ limits, cdm: { byBuid: never } }).service.search(byBuid, searcher)),
      problem(make({ limits, cdmMapper: never }).service.search(byBuid, searcher)),
      problem(make({ limits, huron: { search: never, byHrn: never } }).service.search({ lastName: 'Bunny' }, searcher))
    ];
    expect(await Promise.all(failures)).toEqual(['cdm', 'cdm', 'huron'].map(source => ({ kind: 'sourceFailed', source })));
  });

  it('gives a search one time in all, not one for each request it makes', async () => {
    let asked = 0;
    const slow = <T>(answer: T) => new Promise<T>(resolve => setTimeout(() => resolve(answer), 120));
    // CDM doesn't know them, Huron is asked by BUID and then by name: 360 ms of requests, none over the limit alone
    const cdm: CdmSource = { byBuid: () => slow(undefined) };
    const huron: HuronSource = { search: () => (asked++, slow({ people: [], total: 0 })), byHrn: () => slow(undefined) };
    const both = { sourceIdentifier: 'U99999999', lastName: 'Nobody' };
    expect(await problem(make({ cdm, huron, limits: { timeMs: 180 } }).service.search(both, searcher)))
      .toEqual({ kind: 'sourceFailed', source: 'huron' });
    expect(asked).toBe(1);
    expect(people(await make({ cdm, huron, limits: { timeMs: 5000 } }).service.search(both, searcher)).people).toEqual([]);
  });

  it('says so when the request is refused for its length (the stand-in plays the CDN)', async () => {
    const { service } = make({ huron: new InMemoryHuronSource(SAMPLE_HURON_PEOPLE, 300), limits: { urlBudget: 1800 } });
    const error = await problem(service.search({ ...unit('10000001'), includeSubUnits: true, roles: ['Principal Investigator', 'Grants Manager'] }, searcher));
    expect(error).toEqual({ kind: 'sourceFailed', source: 'huron', status: 403 });
  });
});

describe('the search\'s sources', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    ServiceProvider.reset();
  });

  it('serves the sample people only offline', async () => {
    Object.assign(process.env, { LOCAL_OFFLINE: 'true', LOOKUP_SOURCES: 'sample' });
    const service = await ServiceProvider.getSearchService();
    expect(one(await service.search(criteria({ sourceIdentifier: sampleBuid(1) }), searcher)).display.firstName).toBe('Bugs');

    ServiceProvider.reset();
    Object.assign(process.env, { AWS_LAMBDA_FUNCTION_NAME: 'res-admin-api-ui' });
    expect(ServiceProvider.sources()).toBe('live');
  });
});
