import { GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { generateKeyPairSync } from 'crypto';
import { AddressInfo } from 'net';
import { ApiClaims, CLOCK_SKEW_SECONDS, JwtRejected, generateSigningKey, signApiJwt, signingKeyFromPem, verifyApiJwt } from '../../src/api/ApiJwt';
import {
  DynamoDbTokenStore, InMemoryTokenStore, TokenRecord, hashSecret, newToken, parseToken, secretMatches, statusOf, viewOf
} from '../../src/api/ApiTokens';
import { ApiSettings, bearerOf, exchange } from '../../src/api/Exchange';
import { DynamoDbRateStore, InMemoryRateStore, checkRate, requestsPerMinute } from '../../src/api/RateLimit';
import { InMemoryAccessStore } from '../../src/authorization/AccessStore';
import { Gate } from '../../src/authorization/Gate';
import { ROLES } from '../../src/authorization/Roles';
import { MAX_ACTIVE_TOKENS, TokenRoutes, parseExpiry } from '../../src/handlers/TokenRoutes';
import { Principal } from '../../src/platform/authorization/Principal';

const NOW = new Date('2026-12-07T12:00:00Z');
const SECONDS = Math.floor(NOW.getTime() / 1000);
const URL = 'https://api.example.edu';
const KEY = generateSigningKey('test-1');
const CLAIMS: ApiClaims = { sub: 'porky', tid: '0123456789abcdef', roles: ['ApiUser'], iat: SECONDS, exp: SECONDS + 3600, iss: URL, aud: URL };
const KNOWN = ROLES.map(role => role.name);

const rejection = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JwtRejected);
    return (error as Error).message;
  }
  throw new Error('Not rejected');
};

describe('the API\'s JWTs', () => {
  const verify = (jwt: string, at = NOW.getTime()) => verifyApiJwt(jwt, KEY, { iss: URL, aud: URL }, at);

  it('are ES256, carry the key\'s id and verify with the public key alone', () => {
    const jwt = signApiJwt(CLAIMS, KEY);
    const header = JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url').toString());
    expect(header).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'test-1' });
    // P-256 signatures in JOSE form are 64 bytes
    expect(Buffer.from(jwt.split('.')[2], 'base64url')).toHaveLength(64);
    expect(verify(jwt)).toEqual(CLAIMS);
  });

  it('are refused when expired (past the clock skew), forged, altered, or for another issuer or audience', () => {
    const jwt = signApiJwt(CLAIMS, KEY);
    expect(verify(jwt, (CLAIMS.exp + CLOCK_SKEW_SECONDS - 1) * 1000)).toEqual(CLAIMS);
    expect(rejection(() => verify(jwt, (CLAIMS.exp + CLOCK_SKEW_SECONDS) * 1000))).toMatch(/expired/i);
    expect(rejection(() => verify(signApiJwt(CLAIMS, generateSigningKey('test-1'))))).toBe('The JWT was not signed by this service');
    expect(rejection(() => verify(signApiJwt(CLAIMS, generateSigningKey('test-2'))))).toBeTruthy();
    const [header, , signature] = jwt.split('.');
    const altered = Buffer.from(JSON.stringify({ ...CLAIMS, roles: ['Admin'] })).toString('base64url');
    expect(rejection(() => verify(`${header}.${altered}.${signature}`))).toBe('The JWT was not signed by this service');
    const none = Buffer.from(JSON.stringify({ alg: 'none', kid: 'test-1' })).toString('base64url');
    expect(rejection(() => verify(`${none}.${jwt.split('.')[1]}.`))).toBeTruthy();
    expect(rejection(() => verify(signApiJwt({ ...CLAIMS, iss: 'https://elsewhere' }, KEY)))).toBeTruthy();
    expect(rejection(() => verify(signApiJwt({ ...CLAIMS, aud: 'https://elsewhere' }, KEY)))).toBeTruthy();
    expect(rejection(() => verify(signApiJwt({ ...CLAIMS, roles: 'Admin' } as any, KEY)))).toBeTruthy();
    expect(rejection(() => verify('not.a.jwt'))).toBeTruthy();
    expect(rejection(() => verify('one-part'))).toBeTruthy();
  });

  it('are signed with a key read from PEM, its public half derived', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = signingKeyFromPem('api-7', privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
    expect(verifyApiJwt(signApiJwt(CLAIMS, key), key, { iss: URL, aud: URL }, NOW.getTime())).toEqual(CLAIMS);
  });
});

describe('API tokens', () => {
  it('are rpl_<id>_<secret>, and only a hash of the secret is kept', () => {
    const { token, record } = newToken({ owner: 'porky', label: 'sync', now: NOW });
    const parsed = parseToken(token)!;
    expect(parsed.tokenId).toBe(record.tokenId);
    expect(record).toEqual({ tokenId: parsed.tokenId, secretHash: hashSecret(parsed.secret), owner: 'porky', label: 'sync', createdAt: NOW.toISOString() });
    expect(JSON.stringify(record)).not.toContain(parsed.secret);
    expect(secretMatches(parsed.secret, record)).toBe(true);
    expect(secretMatches(parsed.secret.slice(0, -1) + 'x', record)).toBe(false);
    expect(viewOf(record, NOW)).not.toHaveProperty('secretHash');
    for (const bad of ['', 'rpl_', 'xyz_0123456789abcdef_' + 'a'.repeat(43), 'rpl_0123456789ABCDEF_' + 'a'.repeat(43), 'rpl_0123456789abcdef_short']) {
      expect(parseToken(bad)).toBeUndefined();
    }
  });

  it('are active, expired or revoked', () => {
    const { record } = newToken({ owner: 'porky', label: 'sync', expiresAt: '2026-12-08T00:00:00.000Z', now: NOW });
    expect(statusOf(record, NOW)).toBe('active');
    expect(statusOf(record, new Date('2026-12-08T00:00:00Z'))).toBe('expired');
    expect(statusOf({ ...record, revokedAt: NOW.toISOString() }, NOW)).toBe('revoked');
  });

  it('are kept in DynamoDB: never written over, updated only when they exist, listed by owner a page at a time', async () => {
    const { record } = newToken({ owner: 'porky', label: 'sync', now: NOW });
    const send = jest.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Item: record })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Items: [record], LastEvaluatedKey: { tokenId: record.tokenId } })
      .mockResolvedValueOnce({ Items: [] })
      .mockResolvedValueOnce({ Items: [record] });
    const store = new DynamoDbTokenStore('tokens', { send } as any);
    await store.put(record);
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutCommand);
    expect(send.mock.calls[0][0].input).toEqual({ TableName: 'tokens', Item: record, ConditionExpression: 'attribute_not_exists(tokenId)' });
    expect(await store.get(record.tokenId)).toEqual(record);
    expect(send.mock.calls[1][0]).toBeInstanceOf(GetCommand);

    await store.update(record.tokenId, { revokedAt: NOW.toISOString(), revokedBy: 'bugs' });
    expect(send.mock.calls[2][0]).toBeInstanceOf(UpdateCommand);
    expect(send.mock.calls[2][0].input).toEqual({
      TableName: 'tokens', Key: { tokenId: record.tokenId }, ConditionExpression: 'attribute_exists(tokenId)',
      UpdateExpression: 'SET #f0 = :v0, #f1 = :v1',
      ExpressionAttributeNames: { '#f0': 'revokedAt', '#f1': 'revokedBy' },
      ExpressionAttributeValues: { ':v0': NOW.toISOString(), ':v1': 'bugs' }
    });

    expect(await store.ofOwner('porky')).toEqual([record]);
    expect(send.mock.calls[3][0]).toBeInstanceOf(QueryCommand);
    expect(send.mock.calls[3][0].input).toMatchObject({ IndexName: 'owner-index', ExpressionAttributeValues: { ':owner': 'porky' } });
    expect(send.mock.calls[4][0].input.ExclusiveStartKey).toEqual({ tokenId: record.tokenId });
    expect(await store.all()).toEqual([record]);
    expect(send.mock.calls[5][0]).toBeInstanceOf(ScanCommand);
    await store.update(record.tokenId, {});
    expect(send).toHaveBeenCalledTimes(6);
  });
});

describe('the rate limit', () => {
  afterEach(() => {
    delete process.env.RATE_LIMIT_PER_MINUTE;
  });

  it('counts each token\'s requests in the minute, and says when to try again', async () => {
    const store = new InMemoryRateStore();
    const at = new Date('2026-12-07T12:00:45Z');
    expect(await checkRate(store, 'a', at, 2)).toEqual({ allowed: true });
    expect(await checkRate(store, 'a', at, 2)).toEqual({ allowed: true });
    expect(await checkRate(store, 'b', at, 2)).toEqual({ allowed: true });
    expect(await checkRate(store, 'a', at, 2)).toEqual({ allowed: false, retryAfterSeconds: 15 });
    expect(await checkRate(store, 'a', new Date('2026-12-07T12:01:00Z'), 2)).toEqual({ allowed: true });
  });

  it('defaults to 60 a minute, or RATE_LIMIT_PER_MINUTE', () => {
    expect(requestsPerMinute()).toBe(60);
    process.env.RATE_LIMIT_PER_MINUTE = '5';
    expect(requestsPerMinute()).toBe(5);
    process.env.RATE_LIMIT_PER_MINUTE = 'lots';
    expect(requestsPerMinute()).toBe(60);
  });

  it('counts in DynamoDB with one write, kept for TTL a few minutes past its own', async () => {
    const send = jest.fn().mockResolvedValue({ Attributes: { count: 7 } });
    const store = new DynamoDbRateStore('rate', { send } as any);
    expect(await store.hit('0123456789abcdef', NOW)).toBe(7);
    const minute = Math.floor(NOW.getTime() / 60_000);
    expect(send.mock.calls[0][0]).toBeInstanceOf(UpdateCommand);
    expect(send.mock.calls[0][0].input).toEqual({
      TableName: 'rate', Key: { key: `0123456789abcdef#${minute}` },
      UpdateExpression: 'ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expires)',
      ExpressionAttributeNames: { '#count': 'count' },
      ExpressionAttributeValues: { ':one': 1, ':expires': (minute + 5) * 60 },
      ReturnValues: 'UPDATED_NEW'
    });
  });
});

describe('the exchange', () => {
  const settings: ApiSettings = { url: URL, jwtLifetimeMinutes: 60, key: KEY, requestsPerMinute: 60 };

  const setUp = async (expiresAt?: string) => {
    const tokens = new InMemoryTokenStore();
    const { token, record } = newToken({ owner: 'porky', label: 'sync', expiresAt, now: NOW });
    await tokens.put(record);
    const roles = new InMemoryAccessStore({ porky: ['ApiUser'], daffy: ['Searcher'] });
    const run = (overrides: { authorization?: string; userId?: string; now?: Date } = {}) => exchange({
      authorization: `Bearer ${token}`, userId: 'porky', tokens, roles, rate: new InMemoryRateStore(), knownRoles: KNOWN, settings, now: NOW,
      ...overrides
    });
    return { token, record, tokens, roles, run };
  };

  it('signs a JWT for the token\'s owner, for the lifetime or until the token expires, if sooner', async () => {
    const { record, tokens, run } = await setUp();
    const result = await run();
    expect(result).toMatchObject({ status: 200, owner: 'porky', tokenId: record.tokenId });
    const claims = verifyApiJwt((result as { jwt: string }).jwt, KEY, { iss: URL, aud: URL }, NOW.getTime());
    expect(claims).toEqual({ sub: 'porky', tid: record.tokenId, roles: ['ApiUser'], iat: SECONDS, exp: SECONDS + 3600, iss: URL, aud: URL });
    expect((await tokens.get(record.tokenId))!.lastUsedAt).toBe(NOW.toISOString());

    const soon = await setUp('2026-12-07T12:10:00.000Z');
    const short = await soon.run();
    expect(verifyApiJwt((short as { jwt: string }).jwt, KEY, { iss: URL, aud: URL }, NOW.getTime()).exp).toBe(SECONDS + 600);
  });

  it('refuses a token that doesn\'t verify with one answer, and names why once the secret is proven', async () => {
    const { token, record, tokens, roles, run } = await setUp();
    const errors = async (overrides: Parameters<typeof run>[0]) => {
      const result = await run(overrides);
      return result.status === 200 ? 'ok' : `${result.status} ${result.error}`;
    };
    expect(await errors({ authorization: undefined })).toBe('401 INVALID_TOKEN');
    expect(await errors({ authorization: `Basic ${token}` })).toBe('401 INVALID_TOKEN');
    expect(await errors({ authorization: `Bearer ${token}x` })).toBe('401 INVALID_TOKEN');
    expect(await errors({ userId: 'daffy' })).toBe('401 WRONG_USER');
    expect(await errors({ userId: 'porky@bu.edu' })).toBe('ok');
    expect(await errors({ userId: 'not a principal' })).toBe('401 WRONG_USER');
    await roles.setRoles('porky', ['Searcher'], 'bugs');
    expect(await errors({})).toBe('401 NO_API_ROLE');
    await roles.setRoles('porky', ['Admin'], 'bugs');
    expect(await errors({})).toBe('ok');
    await tokens.update(record.tokenId, { revokedAt: NOW.toISOString() });
    expect(await errors({})).toBe('401 TOKEN_REVOKED');

    const expiring = await setUp('2026-12-07T13:00:00.000Z');
    expect((await expiring.run({ now: new Date('2026-12-07T13:00:00Z') })).status).toBe(401);
  });

  it('reads the bearer of an Authorization header', () => {
    expect(bearerOf('Bearer abc')).toBe('abc');
    expect(bearerOf('bearer  abc ')).toBe('abc');
    expect(bearerOf('Bearer a b')).toBeUndefined();
    expect(bearerOf(undefined)).toBeUndefined();
  });
});

describe('the tokens tab\'s routes', () => {
  const gate = new Gate(new InMemoryAccessStore({ bugs: ['Admin'], porky: ['ApiUser'], petunia: ['ApiUser'] }), KNOWN);
  const accessOf = async (user: string) => (await gate.check('GET', '/api/tokens', Principal.of(user))).access;

  it('shows a user only their own tokens, and an Admin everyone\'s', async () => {
    const routes = new TokenRoutes(new InMemoryTokenStore(), URL, () => NOW);
    await routes.answer({ method: 'POST', path: '/api/tokens', body: JSON.stringify({ label: 'porky\'s' }), access: await accessOf('porky') });
    await routes.answer({ method: 'POST', path: '/api/tokens', body: JSON.stringify({ label: 'petunia\'s' }), access: await accessOf('petunia') });
    const listed = async (user: string) => (await routes.answer({ method: 'GET', path: '/api/tokens', access: await accessOf(user) })).body as any;
    expect((await listed('porky')).tokens.map((token: TokenRecord) => token.label)).toEqual(['porky\'s']);
    expect(await listed('porky')).toMatchObject({ apiUrl: URL, all: false });
    expect((await listed('bugs')).tokens.map((token: TokenRecord) => token.owner).sort()).toEqual(['petunia', 'porky']);
    expect((await listed('bugs')).all).toBe(true);
  });

  it('lets a user revoke only their own token (another\'s is not found), and an Admin anyone\'s', async () => {
    const routes = new TokenRoutes(new InMemoryTokenStore(), URL, () => NOW);
    const issued = (await routes.answer({ method: 'POST', path: '/api/tokens', body: JSON.stringify({ label: 'porky\'s' }), access: await accessOf('porky') })).body as any;
    const revoke = async (user: string) => routes.answer({ method: 'DELETE', path: `/api/tokens/${issued.issued.tokenId}`, access: await accessOf(user) });
    expect(await revoke('petunia')).toEqual({ status: 404, body: { error: 'NOT_FOUND', message: 'No such token' } });
    expect(await revoke('bugs')).toMatchObject({ status: 200, body: { token: { status: 'revoked', revokedBy: 'bugs', owner: 'porky' } } });
    // Revoking again changes nothing
    expect(await revoke('porky')).toMatchObject({ status: 200, body: { token: { revokedBy: 'bugs' } } });
    expect((await routes.answer({ method: 'DELETE', path: '/api/tokens/nonsense', access: await accessOf('bugs') })).status).toBe(404);
  });

  it('allows a new token once an old one is revoked or expired, up to the most active', async () => {
    let now = NOW;
    const routes = new TokenRoutes(new InMemoryTokenStore(), URL, () => now);
    const porky = await accessOf('porky');
    const issue = (body: object) => routes.answer({ method: 'POST', path: '/api/tokens', body: JSON.stringify(body), access: porky });
    await issue({ label: 'short', expiresAt: '2026-12-07' });
    for (let i = 1; i < MAX_ACTIVE_TOKENS; i++) {
      expect((await issue({ label: `token ${i}` })).status).toBe(201);
    }
    expect((await issue({ label: 'too many' })).status).toBe(409);
    now = new Date('2026-12-08T00:00:00Z');
    expect((await issue({ label: 'after the short one expired' })).status).toBe(201);
  });

  it('reads an expiry as the end of that day UTC, or a time, in the future', () => {
    expect(parseExpiry('2026-12-31', NOW)).toEqual({ expiresAt: '2026-12-31T23:59:59.999Z' });
    expect(parseExpiry('2026-12-07T18:00:00Z', NOW)).toEqual({ expiresAt: '2026-12-07T18:00:00.000Z' });
    expect(parseExpiry('2026-12-07', NOW)).toEqual({ expiresAt: '2026-12-07T23:59:59.999Z' });
    expect(parseExpiry(undefined, NOW)).toEqual({});
    expect(parseExpiry('2026-12-06', NOW)).toMatchObject({ status: 400 });
    expect(parseExpiry(20261231, NOW)).toMatchObject({ status: 400 });
  });
});

describe('integration-huron-person\'s AuthToken', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  it('exchanges a token issued here against the local server, over HTTP', async () => {
    Object.assign(process.env, { LOCAL_OFFLINE: 'true', LOOKUP_SOURCES: 'sample', USER_PRINCIPAL: 'porky' });
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    let loaded: {
      app: typeof import('../../src/platform/local/LocalServer').default;
      services: typeof import('../../src/services/ServiceProvider').ServiceProvider;
      AuthToken: typeof import('integration-huron-person').AuthToken;
    } | undefined;
    jest.isolateModules(() => {
      loaded = {
        app: require('../../src/platform/local/LocalServer').default,
        services: require('../../src/services/ServiceProvider').ServiceProvider,
        AuthToken: require('integration-huron-person').AuthToken
      };
    });
    const { app, services, AuthToken } = loaded!;
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      process.env.API_URL = baseUrl;
      const { token, record } = newToken({ owner: 'porky', label: 'AuthToken', now: new Date() });
      await services.getTokenStore().put(record);

      const jwt = await new AuthToken({ authMethod: 'externalToken', externalToken: token, userId: 'porky', baseUrl, loginSvcPath: '/api/v1/token/' }).authenticate();
      const settings = services.getApiSettings();
      expect(verifyApiJwt(jwt, settings.key, { iss: baseUrl, aud: baseUrl })).toMatchObject({ sub: 'porky', tid: record.tokenId });

      const search = await fetch(`${baseUrl}/api/v1/people/search`, {
        method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceIdentifier: 'U90000005' })
      });
      expect(search.status).toBe(200);
      expect(((await search.json()) as any).person).toMatchObject({ hrn: 'hrn:hrs:persons:sample-5' });

      await expect(new AuthToken({ authMethod: 'externalToken', externalToken: token, userId: 'bugs', baseUrl, loginSvcPath: '/api/v1/token/' }).authenticate())
        .rejects.toMatchObject({ response: { status: 401 } });
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    // It loads the whole local server afresh, which can pass Jest's 5 seconds while the other suites run
  }, 30_000);
});
