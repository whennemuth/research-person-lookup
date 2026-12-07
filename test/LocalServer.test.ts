import { LambdaFunctionUrlEvent } from '../src/platform/handlers/LambdaTypes';

/**
 * The handlers as the local server runs them: the UI handler behind the local sign-in, the API handler on its own.
 * The modules read their environment when they load, so each test loads them afresh after setting it.
 */
const ENVIRONMENT = {
  LOCAL_OFFLINE: 'true', LOOKUP_SOURCES: 'sample', LANDSCAPE: 'local', APP_LOGIN_HEADER: 'app-login',
  APP_LOGOUT_HEADER: 'app-logout', APP_AUTHORIZATION: 'true', LOCAL_USER_SWITCHER: 'true', USER_PRINCIPAL: 'bugs'
};

const event = (method: string, path: string): LambdaFunctionUrlEvent => ({
  version: '2.0', routeKey: '$default', rawPath: path, rawQueryString: '', headers: {}, isBase64Encoded: false,
  requestContext: {
    accountId: 'local', apiId: 'local', domainName: 'localhost', domainPrefix: 'local', requestId: 'r', routeKey: '$default',
    stage: 'local', time: '', timeEpoch: 0,
    http: { method, path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'jest' }
  }
});

type Loaded = {
  ui: typeof import('../src/handlers/UiHandler');
  api: typeof import('../src/handlers/ApiHandler');
  server: typeof import('../src/platform/local/LocalServer');
  signIn: InstanceType<typeof import('../scripts/LocalSignIn').LocalSignIn>;
};

const load = (overrides: Record<string, string | undefined> = {}): Loaded => {
  let loaded: Loaded | undefined;
  jest.isolateModules(() => {
    const { LocalSignIn } = require('../scripts/LocalSignIn') as typeof import('../scripts/LocalSignIn');
    const { sampleClaims, sampleUser } = require('../src/services/offline/SampleUsers') as typeof import('../src/services/offline/SampleUsers');
    const principal = overrides.USER_PRINCIPAL ?? 'bugs';
    const sample = sampleUser(principal);
    const signIn = new LocalSignIn({ claims: sample ? sampleClaims(sample) : { buPrincipal: [principal] } });
    process.env.JWT_PUBLIC_KEY = signIn.publicKey;
    loaded = {
      ui: require('../src/handlers/UiHandler'),
      api: require('../src/handlers/ApiHandler'),
      server: require('../src/platform/local/LocalServer'),
      signIn
    };
  });
  return loaded!;
};

type Answer = { status: number; body: string; json: any; headers: Record<string, unknown> };

describe('the local server\'s handlers', () => {
  const saved = { ...process.env };

  const setEnvironment = (overrides: Record<string, string | undefined> = {}) => {
    Object.entries({ ...ENVIRONMENT, ...overrides }).forEach(([name, value]) => {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    });
  };

  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  /** Requests as one sample user, on one server: its in-memory stores last from request to request */
  const as = (user: string, overrides: Record<string, string | undefined> = {}) => {
    setEnvironment({ USER_PRINCIPAL: user, ...overrides });
    const { ui, signIn } = load({ USER_PRINCIPAL: user });
    return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const request: LambdaFunctionUrlEvent = {
        ...event(method, path),
        ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) })
      };
      Object.assign(request.headers, headers);
      signIn.decorate(request);
      const result = await ui.handler(request);
      const isJson = `${result.headers?.['Content-Type'] ?? ''}`.startsWith('application/json') && !!result.body;
      return { status: result.statusCode, body: result.body ?? '', json: isJson ? JSON.parse(result.body!) : undefined, headers: result.headers ?? {} };
    };
  };

  const quietly = () => jest.spyOn(console, 'log').mockImplementation(() => undefined);

  it('shows each role its tabs, and a user without a role whom to ask', async () => {
    const tabsOf = async (user: string) => [...(await as(user)('GET', '/')).body.matchAll(/data-tab="(\w+)"/g)].map(match => match[1]);
    expect(await tabsOf('bugs')).toEqual(['showcase', 'tokens', 'admin']);
    expect(await tabsOf('porky')).toEqual(['showcase', 'tokens']);
    expect(await tabsOf('daffy')).toEqual(['showcase']);
    const elmer = await as('elmer')('GET', '/');
    expect(elmer.status).toBe(200);
    expect(elmer.body).toContain('You have no access to this service');
    expect(elmer.body).toContain('Ask an Admin of the service (bugs) to give you one');
    expect(elmer.body).not.toContain('data-tab=');
    const told = await as('elmer', { ACCESS_CONTACT: 'the research systems team' })('GET', '/');
    expect(told.body).toContain('Ask the research systems team to give you one');
  });

  it('renders the page with its styles, script and data inlined, and the sample sources named', async () => {
    const page = await as('bugs')('GET', '/');
    expect(page.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(page.body).toContain('data-principal="bugs"');
    expect(page.body).toContain('your role: Admin');
    expect(page.body).toContain('<strong>sample</strong>');
    // Mustache escapes / and = in the link, which the browser reads back
    expect(page.body).toContain('switch-user?user&#x3D;porky">Porky Pig</a>');
    expect(page.body).toMatch(/<style>body \{/);
    expect(page.body).toContain('var data = JSON.parse');
    const data = JSON.parse(page.body.match(/<script type="application\/json" id="page-data">(.*?)<\/script>/s)![1]);
    expect(data).toEqual({ admin: true, roles: expect.arrayContaining([expect.objectContaining({ name: 'Searcher' })]) });
    expect(JSON.parse((await as('daffy')('GET', '/')).body.match(/id="page-data">(.*?)<\/script>/s)![1])).toEqual({ admin: false, roles: [] });
  });

  it('answers /api/me with the principal, roles and actions; USER_ROLES overrides the local user\'s', async () => {
    const me = await as('bugs', { USER_ROLES: 'Searcher' })('GET', '/api/me');
    expect(me.json).toEqual({
      buPrincipal: 'bugs', name: 'Bugs Bunny', roles: ['Searcher'], actions: ['people:search', 'lists:read'],
      landscape: 'local', sources: 'sample'
    });
  });

  /** Every route, and who the gate lets through */
  const ROUTE_CASES: { method: string; path: string; body?: unknown; allowed: string[] }[] = [
    { method: 'GET', path: '/', allowed: ['bugs', 'porky', 'daffy', 'elmer'] },
    { method: 'GET', path: '/api/me', allowed: ['bugs', 'porky', 'daffy', 'elmer'] },
    { method: 'POST', path: '/api/search', body: { lastName: 'Bunny' }, allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/orgs', allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/roles', allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/access', allowed: ['bugs'] },
    { method: 'GET', path: '/api/access/daffy', allowed: ['bugs'] },
    { method: 'PUT', path: '/api/access/daffy', body: { roles: ['Searcher'] }, allowed: ['bugs'] },
    { method: 'DELETE', path: '/api/access/elmer', allowed: ['bugs'] },
    // Not built yet, so not mapped: closed to everyone
    { method: 'GET', path: '/api/tokens', allowed: [] },
    { method: 'GET', path: '/api/audit', allowed: [] }
  ];

  it.each(['bugs', 'porky', 'daffy', 'elmer'])('lets %s through only the routes their roles allow', async user => {
    quietly();
    const request = as(user);
    const statuses = [];
    for (const { method, path, body } of ROUTE_CASES) {
      statuses.push(`${method} ${path} ${(await request(method, path, body)).status}`);
    }
    expect(statuses).toEqual(ROUTE_CASES.map(({ method, path, allowed }) => `${method} ${path} ${allowed.includes(user) ? 200 : 403}`));
  });

  it('answers a known route asked with another method 405, naming the methods it takes', async () => {
    expect(await as('elmer')('DELETE', '/api/search')).toMatchObject({ status: 405, headers: { Allow: 'POST' } });
  });

  it('tells a refused user what they lack', async () => {
    expect((await as('daffy')('GET', '/api/access')).json).toEqual({
      error: 'FORBIDDEN', action: 'access:admin', roles: ['Searcher'], message: 'None of your roles (Searcher) grants access:admin.'
    });
    expect((await as('elmer')('GET', '/api/orgs')).json)
      .toMatchObject({ error: 'FORBIDDEN', message: 'You have no role in this service: ask an Admin of the service for one.' });
  });

  it('lets an Admin give, change and remove roles, but never leave the service without an Admin', async () => {
    const request = as('bugs');
    expect((await request('PUT', '/api/access/Elmer@bu.edu', { roles: ['Searcher', 'ApiUser'] })).json).toEqual({
      principal: 'elmer', added: ['ApiUser'], removed: [], roles: ['ApiUser'], pruned: [{ role: 'Searcher', coveredBy: 'ApiUser' }]
    });
    expect((await request('GET', '/api/access/elmer')).json).toMatchObject({ principal: 'elmer', roles: ['ApiUser'], assignedBy: 'bugs' });
    const list = (await request('GET', '/api/access')).json;
    expect(list.assignments.map((assignment: { principal: string }) => assignment.principal)).toEqual(['bugs', 'daffy', 'elmer', 'porky']);
    expect(list.roles.map((role: { name: string }) => role.name)).toEqual(['Searcher', 'ApiUser', 'Admin']);

    expect(await request('DELETE', '/api/access/bugs')).toMatchObject({ status: 409, json: { error: 'LAST_ADMIN' } });
    expect((await request('PUT', '/api/access/bugs', { roles: ['Searcher'] })).status).toBe(409);
    expect((await request('PUT', '/api/access/porky', { roles: ['Admin'] })).status).toBe(200);
    expect((await request('DELETE', '/api/access/bugs')).json).toMatchObject({ principal: 'bugs', removed: ['Admin'], roles: [] });
    // bugs now holds no role, so the next request is refused
    expect((await request('GET', '/api/access')).status).toBe(403);
  });

  it('refuses a bad change of roles', async () => {
    const request = as('bugs');
    expect(await request('PUT', '/api/access/daffy', { roles: ['Wizard'] })).toMatchObject({ status: 400, json: { error: 'INVALID_ROLE' } });
    expect(await request('PUT', '/api/access/daffy', 'roles=Searcher')).toMatchObject({ status: 400, json: { error: 'INVALID_REQUEST' } });
    expect(await request('PUT', '/api/access/daffy', { roles: 'Searcher' })).toMatchObject({ status: 400, json: { error: 'INVALID_REQUEST' } });
    expect(await request('GET', '/api/access/daffy@example.com')).toMatchObject({ status: 400, json: { error: 'INVALID_PRINCIPAL' } });
  });

  it('sends a request the edge functions did not sign in to the login', async () => {
    setEnvironment();
    const { ui } = load();
    const request = event('GET', '/');
    request.headers['app-login'] = encodeURIComponent('https://idp.example.edu/login');
    const result = await ui.handler(request);
    expect(result.statusCode).toBe(302);
    expect(result.headers?.Location).toBe('https://idp.example.edu/login');
  });

  it('refuses a sign-in token signed with another key', async () => {
    setEnvironment();
    const { ui } = load();
    // JWT_PUBLIC_KEY is the loaded sign-in's: sign the request with another key pair
    const { LocalSignIn } = require('../scripts/LocalSignIn') as typeof import('../scripts/LocalSignIn');
    const forger = new LocalSignIn({ claims: { buPrincipal: ['bugs'] } });
    const request = event('GET', '/api/me');
    forger.decorate(request);
    const result = await ui.handler(request);
    expect(result.statusCode).toBe(401);
  });

  it('sends /api/v1 to the API handler, which is not built yet', async () => {
    setEnvironment();
    const { api, server } = load();
    expect(server.isApiPath('/api/v1')).toBe(true);
    expect(server.isApiPath('/api/v1/people/search')).toBe(true);
    expect(server.isApiPath('/api/v10')).toBe(false);
    expect(server.isApiPath('/api/me')).toBe(false);
    const result = await api.handler(event('POST', '/api/v1/people/search'));
    expect(result.statusCode).toBe(501);
  });

  it('searches the sample people, with whole records only for roles granting person:full', async () => {
    const buid = { sourceIdentifier: 'U90000005' };
    const searcher = await as('daffy')('POST', '/api/search', buid);
    expect(searcher.status).toBe(200);
    expect(searcher.json).toMatchObject({ source: 'huron', display: { firstName: 'Lola', personType: 'student' } });
    expect(searcher.json.person).toBeUndefined();
    expect((await as('porky')('POST', '/api/search', buid)).json.person).toMatchObject({ hrn: 'hrn:hrs:persons:sample-5' });
    expect((await as('bugs')('POST', '/api/search', { lastName: 'Bunny' })).json).toMatchObject({ total: 4, truncated: false });
  });

  it('refuses a search body that isn\'t JSON, and a bad search', async () => {
    const request = as('bugs');
    expect(await request('POST', '/api/search', 'lastName=Bunny')).toMatchObject({ status: 400, json: { error: 'INVALID_SEARCH' } });
    expect(await request('POST', '/api/search', { orgName: 'Research Office' })).toMatchObject({ status: 400, json: { error: 'AMBIGUOUS_ORG' } });
  });

  it('serves the picklists, filled from the sample lists, with an ETag that answers 304', async () => {
    const log = quietly();
    const get = as('daffy');
    const orgs = await get('GET', '/api/orgs');
    expect(orgs.status).toBe(200);
    expect(orgs.json.orgs).toHaveLength(12);
    expect(orgs.json.orgs.slice(0, 2)).toEqual([
      { id: '10000040', hrn: 'hrn:hrs:orgs:sample-10000040', name: 'Acme Gadget Lab', parentHrn: 'hrn:hrs:orgs:sample-10000001', active: true },
      { id: '10000001', hrn: 'hrn:hrs:orgs:sample-10000001', name: 'Acme University', active: true }
    ]);
    expect(orgs.headers).toMatchObject({ 'Cache-Control': 'private, no-cache' });
    expect(log).toHaveBeenCalledWith('Filled the org and role tables from the sample lists: 12 units, 7 roles');

    const etag = orgs.headers.ETag as string;
    expect(await get('GET', '/api/orgs', undefined, { 'if-none-match': etag })).toMatchObject({ status: 304, headers: { ETag: etag } });
    expect((await get('GET', '/api/orgs', undefined, { 'if-none-match': `W/${etag}` })).status).toBe(304);
    expect((await get('GET', '/api/orgs', undefined, { 'if-none-match': '"stale"' })).status).toBe(200);

    const roles = await get('GET', '/api/roles');
    expect(roles.json.roles).toContainEqual({
      hrn: 'hrn:hrs:lists:roles/pi', name: 'Principal Investigator', description: 'The Principal Investigator role (sample)'
    });
    expect(roles.headers.ETag).not.toBe(etag);
  });

  describe('in Lambda', () => {
    const LAMBDA = { AWS_LAMBDA_FUNCTION_NAME: 'person-lookup-ui', ORIGIN_VERIFY_SECRET: 'from-cloudfront' };

    it('refuses a request that didn\'t come through CloudFront', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const request = as('bugs', LAMBDA);
      expect(await request('GET', '/')).toMatchObject({ status: 403, json: { error: 'ACCESS_DENIED' } });
      expect((await request('GET', '/', undefined, { 'x-origin-verify': 'guessed' })).status).toBe(403);
      const unset = as('bugs', { ...LAMBDA, ORIGIN_VERIFY_SECRET: undefined });
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      expect((await unset('GET', '/', undefined, { 'x-origin-verify': 'from-cloudfront' })).status).toBe(500);
    });

    it('never gives the sample users their roles: roles come only from the access table', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const answer = await as('bugs', LAMBDA)('GET', '/api/me', undefined, { 'x-origin-verify': 'from-cloudfront' });
      expect(answer).toMatchObject({ status: 500, json: { error: 'FAILED' } });
      expect(error).toHaveBeenCalledWith(expect.stringContaining('ACCESS_TABLE, which is not set'));
    });
  });
});
