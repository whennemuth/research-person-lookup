import { AuthToken } from 'integration-huron-person';
import { HuronClient, jwtExpiry } from '../../src/search/live/HuronClient';
import { HuronListSource, LiveCdmSource, LiveHuronSource, ROLES_LIST_HRN, holdsPerson, liveEndpoints } from '../../src/search/live/LiveSources';
import { SourceError } from '../../src/search/Sources';

const BASE = 'https://huron.example';
const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`;

type Call = { url: string; headers: Record<string, string> };

/** Stand-in fetch: answers each call from the list in turn, recording what was asked */
const fakeFetch = (answers: { status: number; body?: unknown }[]) => {
  const calls: Call[] = [];
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: `${input}`, headers: (init?.headers ?? {}) as Record<string, string> });
    const answer = answers.shift() ?? { status: 500 };
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status });
  });
  return calls;
};

const client = () => new HuronClient({ authMethod: 'externalToken', externalToken: 'EXTERNAL-TOKEN', userId: 'svc-user', baseUrl: BASE });

describe('the live sources', () => {
  let output: jest.SpyInstance[];

  beforeEach(() => {
    output = (['log', 'info', 'warn', 'error'] as const).map(method => jest.spyOn(console, method).mockImplementation(() => undefined));
  });
  afterEach(() => jest.restoreAllMocks());

  const logged = () => output.flatMap(spy => spy.mock.calls.flat().map(String));
  /** None of these (a credential, or what only the answer held) reached the console */
  const neverLogged = (...values: string[]) => values.forEach(value => expect(logged().join('\n')).not.toContain(value));

  it('searches Huron with its filters, page and fields, with a JWT from the external-token exchange', async () => {
    const authenticate = jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    const calls = fakeFetch([{ status: 200, body: { data: [{ hrn: 'hrn:hrs:persons:1', firstName: 'Bugs' }], pagination: { total: 41 } } }]);
    const source = new LiveHuronSource(client());
    const page = await source.search([[{ field: 'lastName', op: 'eq', value: 'Bunny' }]], 2, 20, ['hrn', 'firstName']);
    expect(page).toEqual({ people: [{ hrn: 'hrn:hrs:persons:1', firstName: 'Bugs' }], total: 41 });
    expect(calls[0].url).toBe(`${BASE}/api/v2/persons?filter[100!lastName!and]=eq:Bunny&pagination[offset]=2&pagination[pageSize]=20&include=hrn,firstName`);
    expect(calls[0].headers.Authorization).toMatch(/^Bearer x\./);
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(logged()).toEqual([
      expect.stringMatching(/^Huron GET https:\/\/huron\.example\/api\/v2\/persons\?filter\[100!lastName!and\]=eq:Bunny&.* answered 200 in \d+ ms$/)
    ]);
    neverLogged('Bugs', 'Bearer', 'EXTERNAL-TOKEN');
  });

  it('keeps its JWT until near expiry, and renews it once on a 401', async () => {
    const authenticate = jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    const calls = fakeFetch([{ status: 200, body: { data: [] } }, { status: 401 }, { status: 200, body: { data: [] } }]);
    const source = new LiveHuronSource(client());
    await source.search([[{ field: 'lastName', op: 'eq', value: 'Bunny' }]], 0, 10);
    await source.search([[{ field: 'lastName', op: 'eq', value: 'Bunny' }]], 0, 10);
    expect(calls).toHaveLength(3);
    expect(authenticate).toHaveBeenCalledTimes(2);
  });

  it('makes one exchange for requests sent together', async () => {
    const authenticate = jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    fakeFetch([{ status: 200, body: { data: [] } }, { status: 200, body: { data: [] } }]);
    const lists = new HuronListSource(client());
    await Promise.all([lists.orgs(), lists.roles()]);
    expect(authenticate).toHaveBeenCalledTimes(1);
  });

  it('fails with the status alone, and logs the request readably but for its credential', async () => {
    jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    fakeFetch([{ status: 403 }]);
    const error = await new LiveHuronSource(client())
      .search([[{ field: 'contactInformation.email', op: 'eq', value: 'bugs.bunny@acme.example' }]], 0, 10)
      .catch(caught => caught);
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ source: 'huron', status: 403, message: 'Huron answered HTTP 403' });
    expect(logged()).toEqual([expect.stringMatching(/=eq:bugs\.bunny@acme\.example&.* answered 403 in \d+ ms$/)]);
    neverLogged('Bearer', 'EXTERNAL-TOKEN');
  });

  it('keeps the external token out of a failed exchange\'s error', async () => {
    const axiosError = Object.assign(new Error('Request failed with status code 401'), {
      response: { status: 401 }, config: { headers: { Authorization: 'Bearer EXTERNAL-TOKEN' } }
    });
    jest.spyOn(AuthToken.prototype, 'authenticate').mockRejectedValue(axiosError);
    const error = await new LiveHuronSource(client()).byHrn('hrn:hrs:persons:1').catch(caught => caught);
    expect(error).toMatchObject({ status: 401, message: 'Huron refused the service\'s external token (HTTP 401)' });
    expect(JSON.stringify(error)).not.toContain('EXTERNAL-TOKEN');
  });

  it('reads a person by HRN, and undefined for a 404', async () => {
    jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    const calls = fakeFetch([{ status: 200, body: { data: { hrn: 'hrn:hrs:persons:1' } } }, { status: 404 }]);
    const source = new LiveHuronSource(client());
    expect(await source.byHrn('hrn:hrs:persons:1')).toEqual({ hrn: 'hrn:hrs:persons:1' });
    expect(calls[0].url).toBe(`${BASE}/api/v2/persons/hrn%3Ahrs%3Apersons%3A1`);
    expect(await source.byHrn('hrn:hrs:persons:2')).toBeUndefined();
  });

  it('logs a request that gets no answer, and says why', async () => {
    const cdm = new LiveCdmSource({ baseUrl: 'https://cdm.example', apiKey: 'CDM-KEY' }, '/person/v1/person');
    const fetching = jest.spyOn(global, 'fetch').mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'TimeoutError' }));
    expect(await cdm.byBuid('U90000001').catch(caught => caught)).toMatchObject({ source: 'cdm', message: 'The BU CDM API timed out' });
    fetching.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await cdm.byBuid('U90000002').catch(caught => caught)).toMatchObject({ source: 'cdm', message: 'The BU CDM API could not be reached' });
    expect(logged()).toEqual([
      expect.stringMatching(/^CDM GET .*buid=U90000001 timed out after \d+ ms$/),
      expect.stringMatching(/^CDM GET .*buid=U90000002 could not be reached after \d+ ms$/)
    ]);
    neverLogged('CDM-KEY');
  });

  it('asks CDM by BUID with its API key, and logs the request but neither the key nor the record', async () => {
    const record = { personid: 'U90000001', personBasic: { names: [{ firstName: 'Bugs' }] } };
    const calls = fakeFetch([{ status: 200, body: { response: [record] } }, { status: 200, body: { response: [] } }, { status: 500 }]);
    const cdm = new LiveCdmSource({ baseUrl: 'https://cdm.example', apiKey: 'CDM-KEY' }, '/person/v1/person');
    expect(await cdm.byBuid('U90000001')).toEqual(record);
    expect(calls[0]).toMatchObject({ url: 'https://cdm.example/person/v1/person?buid=U90000001', headers: { 'x-api-key': 'CDM-KEY' } });
    expect(await cdm.byBuid('U90000002')).toBeUndefined();
    const error = await cdm.byBuid('U90000003').catch(caught => caught);
    expect(error).toMatchObject({ source: 'cdm', status: 500, message: 'The BU CDM API answered HTTP 500' });
    expect(logged()).toEqual([
      expect.stringMatching(/^CDM GET https:\/\/cdm\.example\/person\/v1\/person\?buid=U90000001 answered 200 in \d+ ms$/),
      expect.stringMatching(/buid=U90000002 answered 200 in \d+ ms$/),
      expect.stringMatching(/buid=U90000003 answered 500 in \d+ ms$/)
    ]);
    neverLogged('Bugs', 'CDM-KEY');
  });

  it('takes the empty record CDM gives a BUID it doesn\'t know as not found', async () => {
    const shell = { personid: 'U99999998', personBasic: null, personDetails: { affiliation: [] }, email: [], employeeInfo: { positions: [null] } };
    fakeFetch([{ status: 200, body: { response: [shell] } }]);
    expect(await new LiveCdmSource({ baseUrl: 'https://cdm.example', apiKey: 'K' }, '/p').byBuid('U99999998')).toBeUndefined();
    expect(holdsPerson(shell)).toBe(false);
    expect(holdsPerson({ ...shell, email: [{ address: 'x' }] })).toBe(true);
  });

  it('reads Huron\'s units and roles, every page', async () => {
    jest.spyOn(AuthToken.prototype, 'authenticate').mockResolvedValue(jwt(Date.now() / 1000 + 3600));
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ hrn: `hrn:hrs:orgs:${i}`, name: `Unit ${i}`, sourceIdentifier: `${i}`, parent: { hrn: 'hrn:hrs:orgs:root' } }));
    const calls = fakeFetch([
      { status: 200, body: { data: fullPage } },
      { status: 200, body: { data: [{ hrn: 'hrn:hrs:orgs:root', name: 'Root', id: 'ROOT' }, { hrn: 'hrn:hrs:orgs:x', name: 'No code' }] } },
      { status: 200, body: { data: [{ hrn: 'hrn:hrs:lists:roles/pi', name: 'PI', description: 'Principal' }, { hrn: 'hrn:hrs:lists:roles/old', name: 'Old', active: false }] } }
    ]);
    const lists = new HuronListSource(client());
    const orgs = await lists.orgs();
    expect(orgs).toHaveLength(101);
    expect(orgs[0]).toEqual({ id: '0', hrn: 'hrn:hrs:orgs:0', name: 'Unit 0', parentHrn: 'hrn:hrs:orgs:root', active: true });
    expect(orgs[100]).toEqual({ id: 'ROOT', hrn: 'hrn:hrs:orgs:root', name: 'Root', active: true });
    expect(calls[1].url).toBe(`${BASE}/api/v2/organizations?pagination[offset]=1&pagination[pageSize]=100`);
    expect(await lists.roles()).toEqual([{ hrn: 'hrn:hrs:lists:roles/pi', name: 'PI', description: 'Principal' }]);
    expect(calls[2].url).toContain(`/api/v1/lists/${encodeURIComponent(ROLES_LIST_HRN)}/items?`);
  });

  it('reads a JWT\'s expiry, and assumes ten minutes when it can\'t', () => {
    expect(jwtExpiry(jwt(2_000_000_000))).toBe(2_000_000_000_000);
    expect(jwtExpiry('not-a-jwt', 1000)).toBe(1000 + 600_000);
  });

  it('names what the integration config lacks for a live search', () => {
    expect(() => liveEndpoints({ dataTarget: { endpointConfig: { baseUrl: BASE } }, dataSource: {} } as any))
      .toThrow(/dataTarget.endpointConfig.externalToken, dataTarget.endpointConfig.userId, dataSource.person.endpointConfig.baseUrl/);
  });
});
