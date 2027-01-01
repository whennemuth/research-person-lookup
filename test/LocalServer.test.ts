import Ajv from 'ajv';
import { dirname, join } from 'path';
import { ROUTES } from '../src/authorization/Gate';
import { LambdaFunctionUrlEvent } from '../src/platform/handlers/LambdaTypes';
import { verifyOrigin } from '../src/platform/handlers/OriginVerification';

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
  services: typeof import('../src/services/ServiceProvider').ServiceProvider;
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
      services: require('../src/services/ServiceProvider').ServiceProvider,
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
  const answerOf = (result: Awaited<ReturnType<Loaded['ui']['handler']>>): Answer => {
    const isJson = `${result.headers?.['Content-Type'] ?? ''}`.startsWith('application/json') && !!result.body;
    return { status: result.statusCode, body: result.body ?? '', json: isJson ? JSON.parse(result.body!) : undefined, headers: result.headers ?? {} };
  };

  const requestOf = (method: string, target: string, body?: unknown, headers: Record<string, string> = {}): LambdaFunctionUrlEvent => {
    // A query string goes where the Function URL puts it
    const [path, rawQueryString = ''] = target.split('?');
    const request: LambdaFunctionUrlEvent = {
      ...event(method, path),
      rawQueryString,
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) })
    };
    Object.assign(request.headers, headers);
    return request;
  };

  /**
   * Requests as one sample user, on one server: its in-memory stores last from request to request. `.api` sends a
   * request to the API handler on the same server (no sign-in), and `.services` is its ServiceProvider.
   */
  const as = (user: string, overrides: Record<string, string | undefined> = {}) => {
    setEnvironment({ USER_PRINCIPAL: user, ...overrides });
    const { ui, api, services, signIn } = load({ USER_PRINCIPAL: user });
    const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const sent = requestOf(method, path, body, headers);
      signIn.decorate(sent);
      return answerOf(await ui.handler(sent));
    };
    return Object.assign(request, {
      api: async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Answer> =>
        answerOf(await api.handler(requestOf(method, path, body, headers))),
      services
    });
  };

  const quietly = () => jest.spyOn(console, 'log').mockImplementation(() => undefined);

  it('shows each role its tabs, the API first and Search last, and a user without a role whom to ask', async () => {
    const tabsOf = async (user: string) => [...(await as(user)('GET', '/')).body.matchAll(/<button[^>]*data-tab="(\w+)"/g)].map(match => match[1]);
    expect(await tabsOf('bugs')).toEqual(['api', 'tokens', 'admin', 'role', 'showcase']);
    expect(await tabsOf('porky')).toEqual(['api', 'tokens', 'role', 'showcase']);
    expect(await tabsOf('daffy')).toEqual(['api', 'role', 'showcase']);
    const elmer = await as('elmer')('GET', '/');
    expect(elmer.status).toBe(200);
    expect(elmer.body).toContain('You have no access to this service');
    expect(elmer.body).toContain('Ask an Admin of the service (bugs) to give you one');
    expect(elmer.body).not.toMatch(/<button[^>]*data-tab=/);
    const told = await as('elmer', { ACCESS_CONTACT: 'the research systems team' })('GET', '/');
    expect(told.body).toContain('Ask the research systems team to give you one');
  });

  describe('behind the sign-in\'s viewer-response edge function', () => {
    const JSON_TYPE = 'application/json; charset=utf-8';

    /** The type as a browser gets it: the headers passed through the deployed function itself, from the construct's package */
    const typeAtBrowser = async (headers: Record<string, unknown> | undefined): Promise<string> => {
      const built = join(dirname(require.resolve('shibboleth-sp-at-edge/package.json')), 'build', 'edge-viewer-response.js');
      const { handler } = require(built) as { handler: (event: unknown) => Promise<{ headers: Record<string, { value: string }[]> }> };
      const atEdge = Object.fromEntries(Object.entries(headers ?? {}).map(([key, value]) => [key.toLowerCase(), [{ key, value: `${value}` }]]));
      const response = await handler({ Records: [{ cf: { response: { status: '200', headers: atEdge } } }] });
      expect(response.headers['x-content-type-options']?.[0].value).toBe('nosniff');
      return response.headers['content-type']?.[0].value;
    };

    it('answers every /api route as JSON, so a browser never runs what is in it', async () => {
      quietly();
      const bugs = as('bugs');
      const label = '<img src=x onerror=alert(1)>';
      expect((await bugs('POST', '/api/tokens', { label })).status).toBe(201);
      const paths = Object.keys(ROUTES).filter(path => ROUTES[path].GET);
      expect(paths).toContain('/api/tokens');
      for (const path of paths) {
        const answer = await bugs('GET', path);
        expect([path, answer.status, await typeAtBrowser(answer.headers)]).toEqual([path, 200, JSON_TYPE]);
      }
      expect((await bugs('GET', '/api/tokens')).json.tokens[0].label).toBe(label);
      expect(await typeAtBrowser((await bugs('POST', '/api/search', { sourceIdentifier: 'U90000005' })).headers)).toBe(JSON_TYPE);
    });

    it('answers its refusals as JSON, and the page as HTML', async () => {
      quietly();
      const daffy = as('daffy');
      const refusals: [string, string, unknown, number][] = [
        ['GET', '/api/audit', undefined, 403], ['GET', '/api/nothing', undefined, 403],
        ['DELETE', '/api/me', undefined, 405], ['POST', '/api/search', '{', 400]
      ];
      for (const [method, path, body, status] of refusals) {
        const answer = await daffy(method, path, body);
        expect([path, answer.status, await typeAtBrowser(answer.headers)]).toEqual([path, status, JSON_TYPE]);
      }
      expect(await typeAtBrowser((await daffy('GET', '/')).headers)).toBe('text/html; charset=utf-8');

      // Origin verification refuses in Lambda only
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      process.env.AWS_LAMBDA_FUNCTION_NAME = 'ui';
      delete process.env.ORIGIN_VERIFY_SECRET;
      const refused = verifyOrigin(event('GET', '/api/me'));
      expect(refused?.statusCode).toBe(500);
      expect(await typeAtBrowser(refused?.headers)).toBe(JSON_TYPE);
    });
  });

  it('renders the page with its styles, script and data inlined, and the sample sources named', async () => {
    const page = await as('bugs')('GET', '/');
    expect(page.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(page.body).toContain('data-principal="bugs"');
    expect(page.body).toContain('your role: Admin');
    expect(page.body).toContain('<strong>sample</strong>');
    // Mustache escapes / and = in the link, which the browser reads back
    expect(page.body).toContain('switch-user?user&#x3D;porky">Porky Pig</a>');
    expect(page.body).toMatch(/<style>:root \{/);
    expect(page.body).toContain('var data = JSON.parse');
    const data = JSON.parse(page.body.match(/<script type="application\/json" id="page-data">(.*?)<\/script>/s)![1]);
    expect(data).toEqual({
      principal: 'bugs', showcase: true, fullRecords: true, apiUrl: 'http://localhost:3000',
      limits: { ceiling: 2000, maxRoles: 5, pageSize: 200 },
      tokens: true, admin: true, audit: true, roles: expect.arrayContaining([expect.objectContaining({ name: 'Searcher' })]),
      guides: true
    });
    expect(JSON.parse((await as('daffy')('GET', '/')).body.match(/id="page-data">(.*?)<\/script>/s)![1]))
      .toEqual(expect.objectContaining({ principal: 'daffy', showcase: true, fullRecords: false, tokens: false, admin: false, audit: false, roles: [] }));
  });

  it('shows on Your role the guide of every role a person\'s roles cover, most capable first, then the overview', async () => {
    const guidesOf = async (user: string) => [...(await as(user)('GET', '/')).body.matchAll(/<button[^>]*data-guide="([\w-]+)"[^>]*>([^<]*)</g)]
      .map(match => `${match[1]}:${match[2]}`);
    expect(await guidesOf('bugs')).toEqual(['admin:Admin', 'api-user:ApiUser', 'searcher:Searcher', 'overview:How the Research admin API works']);
    expect(await guidesOf('porky')).toEqual(['api-user:ApiUser', 'searcher:Searcher', 'overview:How the Research admin API works']);
    expect(await guidesOf('daffy')).toEqual(['searcher:Searcher', 'overview:How the Research admin API works']);
    const page = (await as('daffy')('GET', '/')).body;
    // The first guide is shown and the rest hidden; a diagram arrives as its source, for Mermaid in the browser
    expect(page).toMatch(/<article class="guide" id="guide-searcher" role="tabpanel" >/);
    expect(page).toMatch(/<article class="guide" id="guide-overview" role="tabpanel" hidden>/);
    expect(page).toContain('<pre class="mermaid">flowchart TD');
    expect(page).not.toContain('id="guide-admin"');
    const elmer = (await as('elmer')('GET', '/')).body;
    expect(elmer).not.toContain('data-guide=');
    expect(JSON.parse(elmer.match(/id="page-data">(.*?)<\/script>/s)![1]).guides).toBe(false);
  });

  it('answers /api/me with the principal, roles and actions; USER_ROLES overrides the local user\'s', async () => {
    const me = await as('bugs', { USER_ROLES: 'Searcher' })('GET', '/api/me');
    expect(me.json).toEqual({
      buPrincipal: 'bugs', name: 'Bugs Bunny', roles: ['Searcher'], actions: ['people:search', 'lists:read'],
      landscape: 'local', sources: 'sample'
    });
  });

  /** Every route, and who the gate lets through */
  const ROUTE_CASES: { method: string; path: string; body?: unknown; allowed: string[]; ok?: number }[] = [
    { method: 'GET', path: '/', allowed: ['bugs', 'porky', 'daffy', 'elmer'] },
    { method: 'GET', path: '/api/me', allowed: ['bugs', 'porky', 'daffy', 'elmer'] },
    { method: 'POST', path: '/api/search', body: { lastName: 'Bunny' }, allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/orgs', allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/roles', allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/openapi.json', allowed: ['bugs', 'porky', 'daffy'] },
    { method: 'GET', path: '/api/access', allowed: ['bugs'] },
    { method: 'GET', path: '/api/access/daffy', allowed: ['bugs'] },
    { method: 'PUT', path: '/api/access/daffy', body: { roles: ['Searcher'] }, allowed: ['bugs'] },
    { method: 'DELETE', path: '/api/access/elmer', allowed: ['bugs'] },
    { method: 'GET', path: '/api/tokens', allowed: ['bugs', 'porky'] },
    { method: 'POST', path: '/api/tokens', body: { label: 'matrix' }, allowed: ['bugs', 'porky'], ok: 201 },
    // No such token, answered once the gate lets the request through
    { method: 'DELETE', path: '/api/tokens/0123456789abcdef', allowed: ['bugs', 'porky'], ok: 404 },
    { method: 'GET', path: '/api/audit', allowed: ['bugs'] },
    // Not a route: closed to everyone
    { method: 'GET', path: '/api/audits', allowed: [] }
  ];

  it.each(['bugs', 'porky', 'daffy', 'elmer'])('lets %s through only the routes their roles allow', async user => {
    quietly();
    const request = as(user);
    const statuses = [];
    for (const { method, path, body } of ROUTE_CASES) {
      statuses.push(`${method} ${path} ${(await request(method, path, body)).status}`);
    }
    expect(statuses).toEqual(ROUTE_CASES.map(({ method, path, allowed, ok }) => `${method} ${path} ${allowed.includes(user) ? ok ?? 200 : 403}`));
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

  it('sends /api/v1 to the API handler', async () => {
    setEnvironment();
    const { server } = load();
    expect(server.isApiPath('/api/v1')).toBe(true);
    expect(server.isApiPath('/api/v1/people/search')).toBe(true);
    expect(server.isApiPath('/api/v10')).toBe(false);
    expect(server.isApiPath('/api/me')).toBe(false);
  });

  describe('API tokens and the API', () => {
    const bearer = (value: string) => ({ authorization: `Bearer ${value}` });

    /** porky (ApiUser) issues a token on the tokens tab */
    const issued = async (overrides: Record<string, string | undefined> = {}, body: unknown = { label: 'nightly sync' }) => {
      const porky = as('porky', overrides);
      const answer = await porky('POST', '/api/tokens', body);
      expect(answer.status).toBe(201);
      return { porky, token: answer.json.token as string, issued: answer.json.issued };
    };

    it('gives the token once, and keeps only a hash of its secret', async () => {
      const { porky, token, issued: view } = await issued();
      expect(token).toMatch(/^raa_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
      expect(view).toMatchObject({ owner: 'porky', label: 'nightly sync', status: 'active' });
      expect(view.secretHash).toBeUndefined();
      const secret = token.split('_').slice(2).join('_');
      const listed = await porky('GET', '/api/tokens');
      expect(listed.json).toMatchObject({ apiUrl: 'http://localhost:3000', all: false, tokens: [{ tokenId: view.tokenId }] });
      expect(listed.body).not.toContain(secret);
      expect(listed.body).not.toContain('secretHash');
      const stored = await porky.services.getTokenStore().get(view.tokenId);
      expect(JSON.stringify(stored)).not.toContain(secret);
      expect(stored!.secretHash).toHaveLength(43);
    });

    it('exchanges a token for a JWT that searches and reads the picklists', async () => {
      const { porky, token, issued: view } = await issued();
      const exchanged = await porky.api('GET', '/api/v1/token/porky', bearer(token));
      expect(exchanged).toMatchObject({ status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
      const jwt = exchanged.body;
      const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
      expect(claims).toMatchObject({ sub: 'porky', tid: view.tokenId, roles: ['ApiUser'], iss: 'http://localhost:3000', aud: 'http://localhost:3000' });
      expect(claims.exp - claims.iat).toBe(60 * 60);
      expect((await porky.services.getTokenStore().get(view.tokenId))!.lastUsedAt).toBeDefined();

      // An email or a userId with a trailing slash names the same person
      expect((await porky.api('GET', '/api/v1/token/porky%40bu.edu/', bearer(token))).status).toBe(200);

      const search = await porky.api('POST', '/api/v1/people/search', bearer(jwt), { sourceIdentifier: 'U90000005' });
      expect(search.status).toBe(200);
      // ApiUser grants person:full
      expect(search.json.person).toMatchObject({ hrn: 'hrn:hrs:persons:sample-5' });
      quietly();
      expect((await porky.api('GET', '/api/v1/orgs', bearer(jwt))).json.orgs).toHaveLength(12);
      expect((await porky.api('GET', '/api/v1/roles', bearer(jwt))).status).toBe(200);
    });

    it('answers and audits a search whose source doesn\'t answer, on the page and through the API', async () => {
      const { porky, token } = await issued();
      quietly();
      process.env.SEARCH_TIME_LIMIT_SECONDS = '0.05';
      const service = await porky.services.getSearchService();
      (service as any).params.cdm.byBuid = () => new Promise(() => undefined);
      const jwt = (await porky.api('GET', '/api/v1/token/porky', bearer(token))).body;
      const answers = [
        await porky('POST', '/api/search', { sourceIdentifier: 'U90000005' }),
        await porky.api('POST', '/api/v1/people/search', bearer(jwt), { sourceIdentifier: 'U90000005' })
      ];
      for (const { status, json } of answers) {
        expect([status, json]).toEqual([502, { error: 'SOURCE_ERROR', message: 'The BU CDM API did not answer the search' }]);
      }
      const { items } = await porky.services.getAuditStore().list({ limit: 10 });
      const searches = items.filter(item => item.event === 'search');
      expect(searches.map(({ via, status, detail }) => [via, status, detail]).sort())
        .toEqual([['api', 502, 'SOURCE_ERROR'], ['ui', 502, 'SOURCE_ERROR']]);
    });

    it('answers as its specification says', async () => {
      const { porky, token, issued: view } = await issued();
      const spec = (await porky('GET', '/api/openapi.json')).json;
      expect(spec.servers[0].url).toBe('http://localhost:3000');
      const ajv = new Ajv({ strict: false, allErrors: true });
      /** Whether an answer fits what the specification says of its status; its $refs are resolved within the document */
      const fits = (method: string, path: string, answer: Answer): void => {
        const described = spec.paths[path][method].responses[answer.status];
        expect(described).toBeDefined();
        const schema = described.content?.['application/json']?.schema;
        if (schema) {
          const check = ajv.compile({ ...schema, components: spec.components });
          check(answer.json);
          expect({ path, status: answer.status, errors: check.errors }).toEqual({ path, status: answer.status, errors: null });
        }
      };
      quietly();
      const TOKEN = '/api/v1/token/{userId}';
      const SEARCH = '/api/v1/people/search';
      const exchanged = await porky.api('GET', '/api/v1/token/porky', bearer(token));
      fits('get', TOKEN, exchanged);
      fits('get', TOKEN, await porky.api('GET', '/api/v1/token/bugs', bearer(token)));
      fits('get', TOKEN, await porky.api('GET', '/api/v1/token/porky'));
      const jwt = bearer(exchanged.body);

      const one = await porky.api('POST', SEARCH, jwt, { sourceIdentifier: 'U90000005' });
      expect(one.json.display).toBeDefined();
      const several = await porky.api('POST', SEARCH, jwt, { orgId: '10000010', includeSubUnits: true, pageSize: 2 });
      expect(several.json.people).toHaveLength(2);
      expect(several.json.cursor).toBeDefined();
      const none = await porky.api('POST', SEARCH, jwt, { lastName: 'Nobody' });
      expect(none.json.people).toEqual([]);
      const refused = [
        [{}, 'INVALID_SEARCH'], [{ orgId: 'nowhere' }, 'UNKNOWN_ORG'], [{ roles: 'Wizard' }, 'UNKNOWN_ROLE'], [{ lastName: 'Duck', cursor: 'x' }, 'BAD_CURSOR']
      ] as const;
      for (const [body, error] of refused) {
        const answer = await porky.api('POST', SEARCH, jwt, body);
        expect(answer).toMatchObject({ status: 400, json: { error } });
        fits('post', SEARCH, answer);
      }
      for (const answer of [one, several, none, await porky.api('POST', SEARCH, {}, {}), await porky.api('POST', SEARCH, bearer('x'), {})]) {
        fits('post', SEARCH, answer);
      }

      for (const path of ['/api/v1/orgs', '/api/v1/roles']) {
        const list = await porky.api('GET', path, jwt);
        expect(list.status).toBe(200);
        fits('get', path, list);
        const held = await porky.api('GET', path, { ...jwt, 'if-none-match': list.headers.ETag as string });
        expect(held.status).toBe(304);
        fits('get', path, held);
      }

      await porky('DELETE', `/api/tokens/${view.tokenId}`);
      const revoked = await porky.api('GET', '/api/v1/token/porky', bearer(token));
      expect(revoked.json.error).toBe('TOKEN_REVOKED');
      fits('get', TOKEN, revoked);
    });

    it('refuses a token that is wrong, another user\'s, revoked, expired or whose owner lost ApiUser', async () => {
      const { porky, token, issued: view } = await issued();
      const exchange = (value: string | undefined, user = 'porky') =>
        porky.api('GET', `/api/v1/token/${user}`, value === undefined ? {} : bearer(value));
      const refusal = async (value: string | undefined, user?: string) => {
        const answer = await exchange(value, user);
        expect(answer.headers['WWW-Authenticate']).toBe('Bearer');
        return `${answer.status} ${answer.json.error}`;
      };
      expect(await refusal(undefined)).toBe('401 INVALID_TOKEN');
      expect(await refusal('not-a-token')).toBe('401 INVALID_TOKEN');
      expect(await refusal(token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA'))).toBe('401 INVALID_TOKEN');
      expect(await refusal(token.replace(view.tokenId, '0123456789abcdef'))).toBe('401 INVALID_TOKEN');
      expect(await refusal(token, 'bugs')).toBe('401 WRONG_USER');
      expect((await porky.api('POST', '/api/v1/token/porky', bearer(token))).status).toBe(405);

      await porky.services.getAccessStore().setRoles('porky', ['Searcher'], 'bugs');
      expect(await refusal(token)).toBe('401 NO_API_ROLE');
      await porky.services.getAccessStore().setRoles('porky', ['ApiUser'], 'bugs');
      expect((await exchange(token)).status).toBe(200);

      // An expired token: one written with an expiry already past
      const { newToken } = require('../src/api/ApiTokens') as typeof import('../src/api/ApiTokens');
      const old = newToken({ owner: 'porky', label: 'old', expiresAt: '2020-01-01T00:00:00.000Z', now: new Date('2019-01-01') });
      await porky.services.getTokenStore().put(old.record);
      expect(await refusal(old.token)).toBe('401 TOKEN_EXPIRED');

      expect((await porky('DELETE', `/api/tokens/${view.tokenId}`)).json.token).toMatchObject({ status: 'revoked', revokedBy: 'porky' });
      expect(await refusal(token)).toBe('401 TOKEN_REVOKED');
    });

    it('ends a JWT no later than its token, and lets a revoked token\'s JWTs run out', async () => {
      const soon = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const { porky, token, issued: view } = await issued({}, { label: 'short', expiresAt: soon });
      const jwt = (await porky.api('GET', '/api/v1/token/porky', bearer(token))).body;
      const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
      expect(claims.exp).toBe(Math.floor(Date.parse(soon) / 1000));
      await porky('DELETE', `/api/tokens/${view.tokenId}`);
      quietly();
      // No table read on each call: the JWT works until it expires
      expect((await porky.api('GET', '/api/v1/roles', bearer(jwt))).status).toBe(200);
    });

    it('refuses an API call without a JWT, with a forged or expired one, or for an action its roles lack', async () => {
      const { porky } = await issued();
      const { generateSigningKey, signApiJwt } = require('../src/api/ApiJwt') as typeof import('../src/api/ApiJwt');
      const settings = porky.services.getApiSettings();
      const now = Math.floor(Date.now() / 1000);
      const claims = { sub: 'porky', tid: '0123456789abcdef', roles: ['ApiUser'], iat: now, exp: now + 600, iss: settings.url, aud: settings.url };
      const call = async (jwt?: string) => {
        const answer = await porky.api('GET', '/api/v1/roles', jwt ? bearer(jwt) : {});
        return `${answer.status} ${answer.json?.error ?? ''}`.trim();
      };
      quietly();
      expect(await call()).toBe('401 NO_TOKEN');
      expect(await call('a.b.c')).toBe('401 INVALID_JWT');
      // Signed by another key with the same id
      expect(await call(signApiJwt(claims, generateSigningKey('local')))).toBe('401 INVALID_JWT');
      expect(await call(signApiJwt(claims, generateSigningKey('other')))).toBe('401 INVALID_JWT');
      expect(await call(signApiJwt({ ...claims, iat: now - 7200, exp: now - 3600 }, settings.key))).toBe('401 INVALID_JWT');
      expect(await call(signApiJwt({ ...claims, aud: 'https://elsewhere' }, settings.key))).toBe('401 INVALID_JWT');
      expect(await call(signApiJwt(claims, settings.key))).toBe('200');
      // A role the service doesn't know grants nothing
      expect(await call(signApiJwt({ ...claims, roles: ['Overlord'] }, settings.key))).toBe('403 FORBIDDEN');
      const searcher = signApiJwt({ ...claims, roles: ['Searcher'] }, settings.key);
      const search = await porky.api('POST', '/api/v1/people/search', bearer(searcher), { sourceIdentifier: 'U90000005' });
      expect(search.status).toBe(200);
      expect(search.json.person).toBeUndefined();
      expect((await porky.api('GET', '/api/v1/nothing', bearer(searcher))).status).toBe(404);
      expect(await porky.api('DELETE', '/api/v1/orgs', bearer(searcher))).toMatchObject({ status: 405, headers: { Allow: 'GET' } });
    });

    it('limits a token\'s requests per minute, exchanges and calls alike', async () => {
      // Pinned inside one minute, so the count can't roll over mid-test
      jest.useFakeTimers({ now: new Date('2026-12-07T12:00:05Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      try {
        const { porky, token } = await issued({ RATE_LIMIT_PER_MINUTE: '3' });
        const jwt = (await porky.api('GET', '/api/v1/token/porky', bearer(token))).body;
        quietly();
        expect((await porky.api('GET', '/api/v1/roles', bearer(jwt))).status).toBe(200);
        expect((await porky.api('GET', '/api/v1/roles', bearer(jwt))).status).toBe(200);
        expect(await porky.api('GET', '/api/v1/roles', bearer(jwt))).toMatchObject({ status: 429, json: { error: 'RATE_LIMITED' }, headers: { 'Retry-After': '55' } });
        expect((await porky.api('GET', '/api/v1/token/porky', bearer(token))).status).toBe(429);
        jest.setSystemTime(new Date('2026-12-07T12:01:00Z'));
        expect((await porky.api('GET', '/api/v1/roles', bearer(jwt))).status).toBe(200);
      } finally {
        jest.useRealTimers();
      }
    });

    it('refuses a bad label or expiry, and more than the most active tokens one person may hold', async () => {
      const porky = as('porky');
      expect(await porky('POST', '/api/tokens', 'label=x')).toMatchObject({ status: 400, json: { error: 'INVALID_REQUEST' } });
      expect((await porky('POST', '/api/tokens', { label: '  ' })).status).toBe(400);
      expect((await porky('POST', '/api/tokens', { label: 'x'.repeat(101) })).status).toBe(400);
      expect((await porky('POST', '/api/tokens', { label: 'x', expiresAt: '2020-01-01' })).json.message).toBe('expiresAt must be in the future');
      expect((await porky('POST', '/api/tokens', { label: 'x', expiresAt: 'soon' })).status).toBe(400);
      for (let i = 0; i < 10; i++) {
        expect((await porky('POST', '/api/tokens', { label: `token ${i}` })).status).toBe(201);
      }
      expect(await porky('POST', '/api/tokens', { label: 'one too many' })).toMatchObject({ status: 409, json: { error: 'TOO_MANY_TOKENS' } });
    });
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

  describe('the audit trail', () => {
    const trail = async (request: ReturnType<typeof as>, query = '') => {
      const answer = await request('GET', `/api/audit${query}`);
      expect(answer.status).toBe(200);
      return answer.json.items as any[];
    };

    it('records a search with who, the parameters (identifying values masked) and the count, never the values', async () => {
      const bugs = as('bugs');
      await bugs('POST', '/api/search', { lastName: 'Bunny', personType: 'student', includeInactive: true, pageSize: 50 });
      await bugs('POST', '/api/search', { lastName: ' bunny ' });
      await bugs('POST', '/api/search', { sourceIdentifier: 'U90000005' });
      await bugs('POST', '/api/search', { orgName: 'Research Office' });
      const items = await trail(bugs);
      expect(items).toHaveLength(4);
      const [ambiguous, byBuid, again, first] = items;
      expect(first).toMatchObject({
        event: 'search', via: 'ui', actor: 'bugs', status: 200, outcome: 'SUCCEEDED', results: expect.any(Number),
        parameters: { lastName: expect.stringMatching(/^hmac:[\w-]{22}$/), personType: 'student', includeInactive: true, pageSize: 50 }
      });
      // The same name, however typed, masks the same, so repeats show
      expect(again.parameters.lastName).toBe(first.parameters.lastName);
      expect(byBuid).toMatchObject({ results: 1, parameters: { sourceIdentifier: expect.stringMatching(/^hmac:/) } });
      expect(ambiguous).toMatchObject({ status: 400, outcome: 'REFUSED', detail: 'AMBIGUOUS_ORG', parameters: { orgName: 'Research Office' } });
      const recorded = JSON.stringify(items);
      for (const value of ['Bunny', 'bunny', 'U90000005']) {
        expect(recorded).not.toContain(value);
      }
    });

    it('keeps an unknown parameter by name only, and a cursor as given, not its value', async () => {
      const bugs = as('bugs');
      await bugs('POST', '/api/search', { lastName: 'Bunny', nickname: 'Bugsy', cursor: 'eyJmIjoiYWJjIn0' });
      const [item] = await trail(bugs);
      expect(item.parameters).toEqual({ lastName: expect.stringMatching(/^hmac:/), nickname: '(unknown parameter)', cursor: '(given)' });
      expect(JSON.stringify(item)).not.toContain('Bugsy');
      expect(item).toMatchObject({ status: 400, detail: 'INVALID_SEARCH' });
    });

    it('records token issues and revocations, role changes, and refusals by the gate', async () => {
      const bugs = as('bugs');
      const issued = (await bugs('POST', '/api/tokens', { label: 'audit' })).json.issued;
      await bugs('DELETE', `/api/tokens/${issued.tokenId}`);
      await bugs('PUT', '/api/access/daffy', { roles: ['Searcher', 'ApiUser'] });
      await bugs('DELETE', '/api/access/bugs');
      const [lastAdmin, change, revoke, issue] = await trail(bugs);
      expect(issue).toMatchObject({ event: 'token:issue', actor: 'bugs', target: issued.tokenId, outcome: 'SUCCEEDED' });
      expect(revoke).toMatchObject({ event: 'token:revoke', target: issued.tokenId, outcome: 'SUCCEEDED' });
      expect(change).toMatchObject({ event: 'access:change', target: 'daffy', detail: 'roles=ApiUser' });
      expect(lastAdmin).toMatchObject({ event: 'access:change', target: 'bugs', status: 409, outcome: 'REFUSED', detail: 'LAST_ADMIN' });
      expect(JSON.stringify(issue)).not.toContain(issued.label);
    });

    it('records the API\'s exchanges and searches, and lists by person or event, newest first, a page at a time', async () => {
      const porky = as('porky');
      const token = (await porky('POST', '/api/tokens', { label: 'audit' })).json.token as string;
      const bearer = (value: string) => ({ authorization: `Bearer ${value}` });
      const jwt = (await porky.api('GET', '/api/v1/token/porky', bearer(token))).body;
      await porky.api('GET', '/api/v1/token/bugs', bearer(token));
      await porky.api('GET', '/api/v1/token/porky', bearer(token.slice(0, -3) + 'abc'));
      // A token that doesn't exist, and a call with no JWT: not recorded
      await porky.api('GET', '/api/v1/token/porky', bearer('raa_0123456789abcdef_' + 'a'.repeat(43)));
      await porky.api('POST', '/api/v1/people/search', {}, { lastName: 'Bunny' });
      await porky.api('POST', '/api/v1/people/search', bearer(jwt), { email: 'bugs@example.edu' });
      await porky.api('GET', '/api/v1/orgs', bearer(jwt));

      // porky reads it through the access store's Admin, as the gate needs audit:read
      await porky.services.getAccessStore().setRoles('porky', ['Admin'], 'bugs');
      const items = await trail(porky, '?actor=porky');
      expect(items.map(item => `${item.event} ${item.via} ${item.status}${item.detail ? ' ' + item.detail : ''}`)).toEqual([
        'search api 200',
        'token:exchange api 401 INVALID_TOKEN',
        'token:exchange api 401 WRONG_USER',
        'token:exchange api 200',
        'token:issue ui 201'
      ]);
      expect(items[0]).toMatchObject({ actor: 'porky', tokenId: expect.stringMatching(/^[0-9a-f]{16}$/), parameters: { email: expect.stringMatching(/^hmac:/) } });

      expect((await trail(porky, '?event=token:exchange')).map(item => item.status)).toEqual([401, 401, 200]);
      const page = (await porky('GET', '/api/audit?limit=2')).json;
      expect(page.items).toHaveLength(2);
      const next = (await porky('GET', `/api/audit?limit=2&cursor=${page.cursor}`)).json;
      expect(next.items[0].at <= page.items[1].at).toBe(true);
      expect(next.items.map((item: any) => item.id)).not.toContain(page.items[1].id);
      expect(await porky('GET', '/api/audit?event=nonsense')).toMatchObject({ status: 400, json: { error: 'INVALID_FILTER' } });
      expect(await porky('GET', '/api/audit?limit=1000')).toMatchObject({ status: 400, json: { error: 'INVALID_LIMIT' } });
    });

    it('never fails a request when the audit can\'t be written', async () => {
      const bugs = as('bugs');
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      jest.spyOn(bugs.services.getAuditStore(), 'append').mockRejectedValue(new Error('the table is gone'));
      expect((await bugs('POST', '/api/search', { lastName: 'Bunny' })).status).toBe(200);
      expect(error).toHaveBeenCalledWith('Couldn\'t record a search by bugs in the audit trail: Error');
    });
  });

  describe('in Lambda', () => {
    const LAMBDA = { AWS_LAMBDA_FUNCTION_NAME: 'res-admin-api-ui', ORIGIN_VERIFY_SECRET: 'from-cloudfront' };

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
