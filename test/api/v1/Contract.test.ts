/**
 * What version 1 of the API answers, whole: each request below goes through the API's handler, on the sample data, and
 * its status, headers and JSON (its fields' order too) must be the ones saved in ContractAnswers.json. The saved answers
 * say who is found, not only which fields they have, so a search that finds other people fails here even when its answer
 * still fits the specification.
 *
 * A failure means version 1's clients would see a difference. If it is meant, and doesn't break them, record the answers
 * again and read the file's diff:
 *
 *   RECORD_CONTRACT=true npx jest test/api/v1/Contract.test.ts
 *
 * What a client only hands back (a cursor, an ETag, a JWT) is saved as a placeholder: the requests that follow show that
 * it works.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ApiClaims, generateSigningKey, signApiJwt } from '../../../src/api/ApiJwt';
import { newToken } from '../../../src/api/ApiTokens';
import { handler } from '../../../src/handlers/ApiHandler';
import { LambdaFunctionUrlEvent } from '../../../src/platform/handlers/LambdaTypes';
import { OrgEntry } from '../../../src/search/Lists';
import { SourceError } from '../../../src/search/Sources';
import { ServiceProvider } from '../../../src/services/ServiceProvider';
import { InMemoryCdmSource, InMemoryHuronSource, StaticListSource } from '../../../src/services/offline/OfflineSources';
import { SAMPLE_HURON_PEOPLE, SAMPLE_ORGS } from '../../../src/services/offline/SamplePeople';

const ANSWERS = path.join(__dirname, 'ContractAnswers.json');
const RECORDING = process.env.RECORD_CONTRACT === 'true';

const SEARCH = '/api/v1/people/search';
const ORGS = '/api/v1/orgs';
const ROLES = '/api/v1/roles';
const TOKEN = '/api/v1/token/porky';
const API_URL = 'https://api.example.edu';
/** Five seconds into a minute, so the rate limit's count can't roll over, and Retry-After is always the same */
const NOW = new Date('2026-12-07T12:00:05Z');

type Request = {
  method: string;
  path: string;
  /** The roles in the JWT sent (none: no Authorization header, unless `authorization` gives one) */
  roles?: string[];
  authorization?: string;
  headers?: Record<string, string>;
  /** Sent as JSON, or as it is when text */
  body?: unknown;
};
type Answer = { status: number; headers: Record<string, unknown>; body?: any };
type Saved = { request: Omit<Request, 'authorization'>; answer: Answer };

const saved: Record<string, Saved> = RECORDING ? {} : JSON.parse(fs.readFileSync(ANSWERS, 'utf8'));
const seen: Record<string, Saved> = {};

const claims = (roles: string[], more: Partial<ApiClaims> = {}): ApiClaims => {
  const now = Math.floor(Date.now() / 1000);
  return { sub: 'porky', tid: '0123456789abcdef', roles, iat: now, exp: now + 600, iss: API_URL, aud: API_URL, ...more };
};
const jwtOf = (given: ApiClaims): string => signApiJwt(given, ServiceProvider.getApiSettings().key);

/** The handler's answer, its JSON parsed (which keeps the fields' order) */
const send = async ({ method, path: rawPath, roles, authorization, headers = {}, body }: Request): Promise<Answer> => {
  const bearer = authorization ?? (roles && `Bearer ${jwtOf(claims(roles))}`);
  const event: LambdaFunctionUrlEvent = {
    version: '2.0', routeKey: '$default', rawPath, rawQueryString: '', isBase64Encoded: false,
    headers: { ...headers, ...(bearer && { authorization: bearer }) },
    ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    requestContext: {
      accountId: 'local', apiId: 'local', domainName: 'localhost', domainPrefix: 'local', requestId: 'r', routeKey: '$default',
      stage: 'local', time: '', timeEpoch: 0,
      http: { method, path: rawPath, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'jest' }
    }
  };
  const result = await handler(event);
  const isJson = `${result.headers?.['Content-Type'] ?? ''}`.startsWith('application/json');
  return {
    status: result.statusCode,
    headers: { ...result.headers },
    ...(result.body !== undefined && { body: isJson && result.body ? JSON.parse(result.body) : result.body })
  };
};

/** The answer with what a client only hands back replaced by a placeholder */
const withPlaceholders = ({ status, headers, body }: Answer): Answer => ({
  status,
  headers: { ...headers, ...(headers.ETag !== undefined && { ETag: /^"[\w-]+"$/.test(`${headers.ETag}`) ? '<etag>' : headers.ETag }) },
  ...(body !== undefined && {
    body: typeof body === 'string' && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(body) ? '<jwt>'
      : typeof body?.cursor === 'string' && body.cursor ? { ...body, cursor: '<cursor>' } : body
  })
});

/** Hold an answer to the one saved under that name (or save it) */
const hold = (name: string, { authorization, ...request }: Request, answer: Answer): void => {
  if (seen[name]) {
    throw new Error(`Two requests are named "${name}"`);
  }
  const sentCursor = (request.body as any)?.cursor;
  const shown = typeof sentCursor === 'string' && sentCursor.length > 20
    ? { ...request, body: { ...(request.body as object), cursor: '<cursor>' } } : request;
  const now: Saved = JSON.parse(JSON.stringify({ request: shown, answer: withPlaceholders(answer) }));
  seen[name] = now;
  if (!RECORDING) {
    expect(now).toEqual(saved[name]);
    // toEqual() ignores the fields' order
    expect(JSON.stringify(now.answer.body)).toBe(JSON.stringify(saved[name].answer.body));
  }
};

const ask = async (name: string, request: Request): Promise<Answer> => {
  const answer = await send(request);
  hold(name, request, answer);
  return answer;
};

const search = (body: unknown, roles: string[] = ['Searcher']): Request => ({ method: 'POST', path: SEARCH, roles, body });

describe('version 1 of the API', () => {
  const environment = { ...process.env };

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    Object.assign(process.env, { LOCAL_OFFLINE: 'true', LOOKUP_SOURCES: 'sample', LANDSCAPE: 'local', API_URL, RATE_LIMIT_PER_MINUTE: '1000' });
    ['API_JWT_PRIVATE_KEY', 'API_JWT_KID', 'API_JWT_LIFETIME_MINUTES', 'AUDIT_HMAC_KEY', 'USER_PRINCIPAL', 'USER_ROLES']
      .forEach(name => delete process.env[name]);
    ServiceProvider.reset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    ServiceProvider.reset();
    process.env = { ...environment };
  });

  afterAll(() => {
    if (RECORDING) {
      fs.writeFileSync(ANSWERS, `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  describe('finds', () => {
    const SEARCHES: [string, unknown, string[]?][] = [
      // One person
      ['a person in CDM, by BUID', { sourceIdentifier: 'U90000001' }],
      ['a person in CDM, whole, for an ApiUser', { sourceIdentifier: 'U90000001' }, ['ApiUser']],
      ['a person in CDM whose unit is not in the list', { sourceIdentifier: 'U90000099' }],
      ['a person only in Huron, by BUID', { sourceIdentifier: 'U90000005' }],
      ['a person only in Huron, whole, for an ApiUser', { sourceIdentifier: 'U90000005' }, ['ApiUser']],
      ['a person by BUID, under its other name and in lower case', { personid: ' u90000005 ' }],
      ['a person by BUID, whatever else is given', { sourceIdentifier: 'U90000001', lastName: 'Duck' }],
      ['a person by email, in any case', { email: 'Porky.Pig@ACME.example' }],
      ['a person with a middle name and a secondary unit', { lastName: 'Coyote' }],
      ['a person with no title', { lastName: 'Runner' }],
      ['a person whole by name, for an ApiUser', { firstName: 'Porky', lastName: 'Pig' }, ['ApiUser']],
      // By BUID, not found
      ['no one, by a BUID no one has', { sourceIdentifier: 'U99999999' }],
      ['people by the other fields when no one has the BUID', { sourceIdentifier: 'U99999999', lastName: 'Duck' }],
      // Several
      ['people of one last name', { lastName: 'bunny' }],
      ['people of one last name, for an ApiUser', { lastName: 'Bunny' }, ['ApiUser']],
      ['no one, by a name no one has', { lastName: 'Nobody' }],
      ['students', { lastName: 'Bunny', personType: 'student' }],
      ['affiliates', { orgId: '10000040', personType: 'affiliate' }],
      ['employees, but for those with no title', { orgId: '10000040', personType: 'employee' }],
      ['people of a unit, in any of its three places', { orgId: '10000011' }],
      ['people of a unit, by its name', { orgName: 'department of slapstick' }],
      ['people of a unit and those below it', { orgId: '10000010', includeSubUnits: true }],
      ['people holding a role, by its name', { roles: 'Principal Investigator' }],
      ['people holding any of several roles', { roles: ['Grants Manager', 'hrn:hrs:lists:roles/irb-reviewer'] }],
      ['no inactive people, unasked', { lastName: 'Le Pew' }],
      ['inactive people, when asked', { lastName: 'Le Pew', includeInactive: true }],
      ['a person, ignoring empty fields', { lastName: 'Fudd', firstName: ' ', email: null, roles: [], includeInactive: null }]
    ];

    // Every row full: Jest would pass its own callback for a missing item
    it.each(SEARCHES.map(([name, body, roles = ['Searcher']]) => [name, body, roles] as const))('%s', async (name, body, roles) => {
      expect((await ask(`finds ${name}`, search(body, roles))).status).toBe(200);
    });

    /** Every page of a search, each held to its saved answer; the last has no cursor */
    const pages = async (name: string, body: object): Promise<any[]> => {
      const found: any[] = [];
      let cursor: string | undefined;
      do {
        const { body: page } = await ask(`${name}, page ${found.length + 1}`, search({ ...body, ...(cursor && { cursor }) }));
        found.push(page);
        cursor = page.cursor;
      } while (cursor && found.length < 20);
      return found;
    };

    it('people a page at a time', async () => {
      const found = await pages('finds people a page at a time', { lastName: 'Bunny', pageSize: 3 });
      expect(found.map(page => page.people.length)).toEqual([3, 1]);
    });

    it('people a page at a time, in a search of several Huron queries', async () => {
      const found = await pages('finds people of a unit holding any of several roles',
        { orgId: '10000010', includeSubUnits: true, roles: ['Principal Investigator', 'IRB Reviewer', 'Department Administrator'], pageSize: 2 });
      expect(found.length).toBeGreaterThan(2);
      expect(found.every(page => page.total === undefined)).toBe(true);
    });

    it('100 people a page unless asked, and 2,000 a search at the most', async () => {
      const crowd = (count: number) => {
        const people = Array.from({ length: count }, (_, i) => ({ ...SAMPLE_HURON_PEOPLE[1], hrn: `hrn:hrs:persons:crowd-${i}` }));
        jest.spyOn(InMemoryHuronSource.prototype, 'search').mockImplementation(async (_, page, pageSize) =>
          ({ people: people.slice(page * pageSize, (page + 1) * pageSize), total: count }));
      };
      const all = async (body: object) => {
        const sizes: number[] = [];
        let last: any = {};
        do {
          last = (await send(search({ ...body, ...(last.cursor && { cursor: last.cursor }) }))).body;
          sizes.push(last.people.length);
        } while (last.cursor && sizes.length < 50);
        return { pages: sizes.length, people: sizes.reduce((sum, size) => sum + size, 0), first: sizes[0], total: last.total, truncated: last.truncated };
      };
      crowd(2000);
      expect(await all({ lastName: 'Duck' })).toEqual({ pages: 20, people: 2000, first: 100, total: 2000, truncated: false });
      crowd(2001);
      expect(await all({ lastName: 'Duck', pageSize: 200 })).toEqual({ pages: 10, people: 2000, first: 200, total: 2001, truncated: true });
      await ask('says at once that more people match than a search serves', search({ lastName: 'Duck', pageSize: 1 }));
    });
  });

  describe('refuses a search', () => {
    const long = (length: number): string => 'x'.repeat(length);
    const REFUSED: [string, unknown, string][] = [
      ['with no body', undefined, 'INVALID_SEARCH'],
      ['that isn\'t JSON', 'lastName=Bunny', 'INVALID_SEARCH'],
      ['that isn\'t an object', [], 'INVALID_SEARCH'],
      ['with nothing given', {}, 'INVALID_SEARCH'],
      ['by person type alone', { personType: 'student' }, 'INVALID_SEARCH'],
      ['with unknown parameters', { lastName: 'Duck', shoeSize: 9, hat: 'no' }, 'INVALID_SEARCH'],
      ['with a malformed BUID', { sourceIdentifier: 'U1234567' }, 'INVALID_SEARCH'],
      ['with a BUID too long', { sourceIdentifier: 'U123456789' }, 'INVALID_SEARCH'],
      ['with two different BUIDs', { sourceIdentifier: 'U90000001', personid: 'U90000002' }, 'INVALID_SEARCH'],
      ['with part of an email', { email: 'bugs' }, 'INVALID_SEARCH'],
      ['with an email too long', { email: long(255) }, 'INVALID_SEARCH'],
      ['with a name that isn\'t text', { lastName: 7 }, 'INVALID_SEARCH'],
      ['with a name too long', { firstName: long(101) }, 'INVALID_SEARCH'],
      ['with a unit\'s code and name', { orgId: '10000011', orgName: 'Research Office' }, 'INVALID_SEARCH'],
      ['with a unit\'s code too long', { orgId: long(101) }, 'INVALID_SEARCH'],
      ['with a unit\'s name too long', { orgName: long(201) }, 'INVALID_SEARCH'],
      ['with sub-units of no unit', { lastName: 'Duck', includeSubUnits: true }, 'INVALID_SEARCH'],
      ['with an unknown person type', { lastName: 'Duck', personType: 'wizard' }, 'INVALID_SEARCH'],
      ['with a role that isn\'t text', { roles: [7] }, 'INVALID_SEARCH'],
      ['with too many roles', { roles: ['1', '2', '3', '4', '5', '6'] }, 'INVALID_SEARCH'],
      ['with a flag that isn\'t true or false', { lastName: 'Duck', includeInactive: 'yes' }, 'INVALID_SEARCH'],
      ['for an empty page', { lastName: 'Duck', pageSize: 0 }, 'INVALID_SEARCH'],
      ['for a page too large', { lastName: 'Duck', pageSize: 201 }, 'INVALID_SEARCH'],
      ['with an empty cursor', { lastName: 'Duck', cursor: '' }, 'INVALID_SEARCH'],
      ['by an unknown unit code', { orgId: '99999999' }, 'UNKNOWN_ORG'],
      ['by an unknown unit name', { orgName: 'Slapstick' }, 'UNKNOWN_ORG'],
      ['by a unit name two units have', { orgName: 'Research Office' }, 'AMBIGUOUS_ORG'],
      ['by an unknown role', { roles: 'Wizard' }, 'UNKNOWN_ROLE'],
      ['by several unknown roles', { roles: ['Wizard', 'Principal Investigator', 'Witch'] }, 'UNKNOWN_ROLE'],
      ['with a cursor no page gave', { lastName: 'Duck', cursor: 'x' }, 'BAD_CURSOR'],
      ['by BUID alone with a cursor', { sourceIdentifier: 'U90000001', cursor: 'x' }, 'BAD_CURSOR'],
      ['whose values are too long for Huron', { firstName: 'é'.repeat(100), lastName: 'é'.repeat(100), email: `${'é'.repeat(200)}@bu.edu` }, 'TOO_BROAD']
    ];

    it.each(REFUSED)('%s', async (name, body, code) => {
      const answer = await ask(`refuses a search ${name}`, search(body));
      expect(answer).toMatchObject({ status: 400, body: { error: code } });
    });

    it('with another search\'s cursor', async () => {
      const { cursor } = (await send(search({ lastName: 'Bunny', pageSize: 2 }))).body;
      const answer = await ask('refuses a search with another search\'s cursor', search({ lastName: 'Duck', pageSize: 2, cursor }));
      expect(answer).toMatchObject({ status: 400, body: { error: 'BAD_CURSOR' } });
    });

    it('that would take too many Huron queries', async () => {
      const [root] = SAMPLE_ORGS;
      // Codes so long that only 25 fit in a query
      const below: OrgEntry[] = Array.from({ length: 3000 }, (_, i) =>
        ({ id: `${i}`.padStart(60, '0'), hrn: `hrn:hrs:orgs:below-${i}`, name: `Unit ${i}`, parentHrn: root.hrn, active: true }));
      jest.spyOn(StaticListSource.prototype, 'orgs').mockResolvedValue([root, ...below]);
      const answer = await ask('refuses a search that would take too many Huron queries', search({ orgId: root.id, includeSubUnits: true }));
      expect(answer).toMatchObject({ status: 400, body: { error: 'TOO_BROAD' } });
    });
  });

  describe('says so when', () => {
    it('Huron or CDM doesn\'t answer', async () => {
      jest.spyOn(InMemoryHuronSource.prototype, 'search').mockRejectedValue(new SourceError('huron', 503, 'Down'));
      jest.spyOn(InMemoryCdmSource.prototype, 'byBuid').mockRejectedValue(new Error('No connection'));
      expect((await ask('says that Huron did not answer', search({ lastName: 'Duck' }))).status).toBe(502);
      expect((await ask('says that CDM did not answer', search({ sourceIdentifier: 'U90000001' }))).status).toBe(502);
    });

    it('the units or roles can\'t be read', async () => {
      jest.spyOn(StaticListSource.prototype, 'orgs').mockRejectedValue(new Error('No table'));
      expect((await ask('says that the units could not be read', { method: 'GET', path: ORGS, roles: ['Searcher'] })).status).toBe(503);
      expect((await ask('says that the roles could not be read', { method: 'GET', path: ROLES, roles: ['Searcher'] })).status).toBe(503);
      expect((await ask('says that a search by unit could not read the units', search({ orgId: '10000011' }))).status).toBe(502);
      expect((await ask('says that a search failed', search({ sourceIdentifier: 'U90000001' }))).status).toBe(500);
    });

    it('it isn\'t configured', async () => {
      const request = { method: 'GET', path: ROLES, roles: ['Searcher'] };
      jest.spyOn(ServiceProvider, 'load').mockRejectedValue(new Error('No secret'));
      expect((await ask('says that the request failed', request)).status).toBe(500);
    });
  });

  it.each([['units', ORGS], ['roles', ROLES]])('lists the %s, and says when the list held is current', async (what, listPath) => {
    const list = await ask(`lists the ${what}`, { method: 'GET', path: listPath, roles: ['Searcher'] });
    expect(list.status).toBe(200);
    const held = await send({ method: 'GET', path: listPath, roles: ['Searcher'], headers: { 'if-none-match': `W/${list.headers.ETag}` } });
    hold(`says that the ${what} held are current`, { method: 'GET', path: listPath, roles: ['Searcher'], headers: { 'if-none-match': 'W/<etag>' } }, held);
    expect(held.status).toBe(304);
    const old = await send({ method: 'GET', path: listPath, roles: ['Searcher'], headers: { 'if-none-match': '"old"' } });
    expect(old).toEqual(list);
  });

  describe('refuses a request', () => {
    const REFUSED: [string, Request, number][] = [
      ['for a path it doesn\'t have', { method: 'GET', path: '/api/v1/nothing' }, 404],
      ['for a version it doesn\'t have', { method: 'POST', path: '/api/v2/people/search', body: { lastName: 'Duck' } }, 404],
      ['to read the search', { method: 'GET', path: SEARCH }, 405],
      ['to change the units', { method: 'DELETE', path: ORGS }, 405],
      ['to post to the token exchange', { method: 'POST', path: TOKEN }, 405],
      ['with no JWT', { method: 'POST', path: SEARCH, body: { lastName: 'Duck' } }, 401],
      ['with a malformed JWT', { method: 'GET', path: ORGS, authorization: 'Bearer nonsense' }, 401],
      ['by a role that grants nothing', { method: 'GET', path: ORGS, roles: ['Overlord'] }, 403],
      ['by no role', search({ lastName: 'Duck' }, []), 403]
    ];

    it.each(REFUSED)('%s', async (name, request, status) => {
      expect((await ask(`refuses a request ${name}`, request)).status).toBe(status);
    });

    it('with a JWT that is expired, forged or for another service', async () => {
      const { key } = ServiceProvider.getApiSettings();
      const now = Math.floor(NOW.getTime() / 1000);
      const JWTS: [string, string][] = [
        ['an expired JWT', jwtOf(claims(['Searcher'], { iat: now - 7200, exp: now - 3600 }))],
        ['a forged JWT', signApiJwt(claims(['Searcher']), generateSigningKey(key.kid))],
        ['a JWT for another service', jwtOf(claims(['Searcher'], { aud: 'https://elsewhere' }))]
      ];
      for (const [what, jwt] of JWTS) {
        const answer = await ask(`refuses a request with ${what}`, { method: 'GET', path: ORGS, authorization: `Bearer ${jwt}` });
        expect(answer).toMatchObject({ status: 401, body: { error: 'INVALID_JWT' } });
      }
    });

    it('over the rate limit, before it looks at the roles', async () => {
      process.env.RATE_LIMIT_PER_MINUTE = '1';
      expect((await send({ method: 'GET', path: ORGS, roles: ['Overlord'] })).status).toBe(403);
      expect((await ask('refuses a request over the rate limit', { method: 'GET', path: ORGS, roles: ['Overlord'] })).status).toBe(429);
    });
  });

  it('takes a path that ends in a slash, and HEAD for GET', async () => {
    const list = await send({ method: 'GET', path: ORGS, roles: ['Searcher'] });
    expect(await send({ method: 'GET', path: `${ORGS}/`, roles: ['Searcher'] })).toEqual(list);
    expect(await send({ method: 'HEAD', path: ORGS, roles: ['Searcher'] })).toEqual(list);
  });

  describe('exchanges an API token', () => {
    const issue = async (more: { expiresAt?: string; now?: Date } = {}) => {
      const issued = newToken({ owner: 'porky', label: 'nightly sync', now: NOW, ...more });
      await ServiceProvider.getTokenStore().put(issued.record);
      return issued;
    };
    const exchange = (token: string, tokenPath = TOKEN): Request => ({ method: 'GET', path: tokenPath, authorization: `Bearer ${token}` });

    it('for a JWT the other routes take', async () => {
      const { token } = await issue();
      const { status, body: jwt } = await ask('exchanges an API token for a JWT', exchange(token));
      expect(status).toBe(200);
      expect((await send(exchange(token, `${TOKEN}%40bu.edu`))).status).toBe(200);
      const answer = await send({ method: 'POST', path: SEARCH, authorization: `Bearer ${jwt}`, body: { sourceIdentifier: 'U90000005' } });
      // porky's own role, ApiUser, grants the whole record
      expect(answer).toEqual(await send(search({ sourceIdentifier: 'U90000005' }, ['ApiUser'])));
    });

    it('unless it is wrong, someone else\'s, expired, revoked, or its owner lost the role', async () => {
      const refused = async (name: string, request: Request, error: string) =>
        expect(await ask(`refuses to exchange ${name}`, request)).toMatchObject({ status: 401, body: { error } });
      const { token, record } = await issue();
      await refused('no token', { method: 'GET', path: TOKEN }, 'INVALID_TOKEN');
      await refused('a wrong token', exchange('raa_nonsense'), 'INVALID_TOKEN');
      await refused('someone else\'s token', exchange(token, '/api/v1/token/bugs'), 'WRONG_USER');
      const old = await issue({ expiresAt: '2020-01-01T00:00:00.000Z', now: new Date('2019-01-01') });
      await refused('an expired token', exchange(old.token), 'TOKEN_EXPIRED');
      await ServiceProvider.getAccessStore().setRoles('porky', ['Searcher'], 'bugs');
      await refused('the token of someone who lost the role', exchange(token), 'NO_API_ROLE');
      await ServiceProvider.getAccessStore().setRoles('porky', ['ApiUser'], 'bugs');
      await ServiceProvider.getTokenStore().update(record.tokenId, { revokedAt: NOW.toISOString(), revokedBy: 'porky' });
      await refused('a revoked token', exchange(token), 'TOKEN_REVOKED');
    });

    it('unless it is over the rate limit', async () => {
      process.env.RATE_LIMIT_PER_MINUTE = '1';
      const { token } = await issue();
      expect((await send(exchange(token))).status).toBe(200);
      expect((await ask('refuses to exchange a token over the rate limit', exchange(token))).status).toBe(429);
    });
  });

  it('has no saved answer that no request here gives', () => {
    // Only when every test above ran (not with -t)
    if (Object.keys(seen).length >= Object.keys(saved).length) {
      expect(Object.keys(saved).filter(name => !seen[name])).toEqual([]);
    }
  });
});
