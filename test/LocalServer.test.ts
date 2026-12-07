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
  });

  it('shows a signed-in sample user their roles and the sources', async () => {
    setEnvironment();
    const { ui, signIn } = load();
    const request = event('GET', '/');
    signIn.decorate(request);
    const result = await ui.handler(request);
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain('data-principal="bugs"');
    expect(result.body).toContain('Your roles: <strong>Admin</strong>');
    expect(result.body).toContain('<strong>sample</strong>');
    expect(result.body).toContain('/local/switch-user?user=porky');
  });

  it('answers /api/me with the principal and roles, and USER_ROLES overrides the local user\'s', async () => {
    setEnvironment({ USER_ROLES: 'Searcher' });
    const { ui, signIn } = load();
    const request = event('GET', '/api/me');
    signIn.decorate(request);
    const result = await ui.handler(request);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body!)).toMatchObject({ buPrincipal: 'bugs', roles: ['Searcher'], sources: 'sample', landscape: 'local' });
  });

  it('shows a user without a role that they have no access', async () => {
    setEnvironment({ USER_PRINCIPAL: 'elmer' });
    const { ui, signIn } = load({ USER_PRINCIPAL: 'elmer' });
    const request = event('GET', '/');
    signIn.decorate(request);
    const result = await ui.handler(request);
    expect(result.body).toContain('You have no access');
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

  const searchAs = async (user: string, body: string) => {
    setEnvironment({ USER_PRINCIPAL: user });
    const { ui, signIn } = load({ USER_PRINCIPAL: user });
    const request = { ...event('POST', '/api/search'), body };
    signIn.decorate(request);
    const result = await ui.handler(request);
    return { status: result.statusCode, body: JSON.parse(result.body!) };
  };

  it('searches the sample people for any role, with whole records for ApiUser and Admin', async () => {
    const buid = JSON.stringify({ sourceIdentifier: 'U90000005' });
    const searcher = await searchAs('daffy', buid);
    expect(searcher.status).toBe(200);
    expect(searcher.body).toMatchObject({ source: 'huron', display: { firstName: 'Lola', personType: 'student' } });
    expect(searcher.body.person).toBeUndefined();
    expect((await searchAs('porky', buid)).body.person).toMatchObject({ hrn: 'hrn:hrs:persons:sample-5' });
    expect((await searchAs('bugs', JSON.stringify({ lastName: 'Bunny' }))).body).toMatchObject({ total: 4, truncated: false });
  });

  it('refuses a search from a user without a role, a body that isn\'t JSON, and a bad search', async () => {
    expect((await searchAs('elmer', '{"lastName":"Bunny"}')).status).toBe(403);
    expect(await searchAs('bugs', 'lastName=Bunny')).toMatchObject({ status: 400, body: { error: 'INVALID_SEARCH' } });
    expect(await searchAs('bugs', '{"orgName":"Research Office"}')).toMatchObject({ status: 400, body: { error: 'AMBIGUOUS_ORG' } });
  });

  it('serves the picklists, filled from the sample lists, with an ETag that answers 304', async () => {
    setEnvironment();
    const { ui, signIn } = load();
    const get = async (path: string, headers: Record<string, string> = {}) => {
      const request = event('GET', path);
      Object.assign(request.headers, headers);
      signIn.decorate(request);
      return ui.handler(request);
    };
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const orgs = await get('/api/orgs');
    expect(orgs.statusCode).toBe(200);
    const units = JSON.parse(orgs.body!).orgs;
    expect(units).toHaveLength(12);
    expect(units.slice(0, 2)).toEqual([
      { id: '10000040', hrn: 'hrn:hrs:orgs:sample-10000040', name: 'Acme Gadget Lab', parentHrn: 'hrn:hrs:orgs:sample-10000001', active: true },
      { id: '10000001', hrn: 'hrn:hrs:orgs:sample-10000001', name: 'Acme University', active: true }
    ]);
    expect(orgs.headers).toMatchObject({ 'Cache-Control': 'private, no-cache' });
    expect(log).toHaveBeenCalledWith('Filled the org and role tables from the sample lists: 12 units, 7 roles');
    log.mockRestore();

    const etag = orgs.headers!.ETag as string;
    expect(await get('/api/orgs', { 'if-none-match': etag })).toMatchObject({ statusCode: 304, headers: { ETag: etag } });
    expect(await get('/api/orgs', { 'if-none-match': `W/${etag}` })).toMatchObject({ statusCode: 304 });
    expect((await get('/api/orgs', { 'if-none-match': '"stale"' })).statusCode).toBe(200);

    const roles = await get('/api/roles');
    expect(JSON.parse(roles.body!).roles).toContainEqual({
      hrn: 'hrn:hrs:lists:roles/pi', name: 'Principal Investigator', description: 'The Principal Investigator role (sample)'
    });
    expect(roles.headers!.ETag).not.toBe(etag);
  });

  it('refuses the picklists to a user without a role', async () => {
    setEnvironment({ USER_PRINCIPAL: 'elmer' });
    const { ui, signIn } = load({ USER_PRINCIPAL: 'elmer' });
    const request = event('GET', '/api/orgs');
    signIn.decorate(request);
    expect(await ui.handler(request)).toMatchObject({ statusCode: 403 });
  });

  it('never serves sample role assignments in Lambda', async () => {
    setEnvironment({ AWS_LAMBDA_FUNCTION_NAME: 'person-lookup-ui' });
    const { ui, signIn } = load();
    const request = event('GET', '/');
    signIn.decorate(request);
    await expect(ui.handler(request)).rejects.toThrow(/only an offline implementation/);
  });
});
