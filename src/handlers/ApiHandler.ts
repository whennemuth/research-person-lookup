/**
 * The API Lambda's handler: the token exchange and /api/v1/*, authenticated by API tokens and the JWTs exchanged for
 * them, never by the sign-in. Deployed on its own Function URL with no CloudFront; locally, behind the same port as
 * the UI (src/platform/local/LocalServer.ts), without the local sign-in. Server to server only: no CORS.
 *
 * - `GET /api/v1/token/{userId}` with `Authorization: Bearer <API token>`: a JWT, as plain text (src/api/Exchange.ts);
 * - with `Authorization: Bearer <JWT>`, checked with the public key alone (no table read):
 *   - `POST /api/v1/people/search`: the search (whole records for roles granting person:full);
 *   - `GET /api/v1/orgs`, `GET /api/v1/roles`: the picklists, with an ETag.
 * Every request a token makes, exchanges and calls alike, counts against its rate limit: over it gives 429 with
 * Retry-After. A revoked token's JWTs work until they expire (at most the JWT lifetime): the price of no table read
 * on each call.
 *
 * The audit records each exchange of a token that exists and each search with a verified JWT, refused or not, but not
 * a 429 (the rate table counts those) or a request with no verified token or JWT (an open endpoint's noise).
 */
import { JwtRejected, verifyApiJwt } from '../api/ApiJwt';
import { bearerOf, exchange } from '../api/Exchange';
import { checkRate } from '../api/RateLimit';
import { auditedParameters, errorCodeOf, record, searchCounts } from '../audit/Audit';
import { Action, ROLES, actionsOf } from '../authorization/Roles';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { isRunningInLambda } from '../platform/Utils';
import { API_URL, ServiceProvider } from '../services/ServiceProvider';
import { bodyOf, describe, headerOf, json, picklistResponse, searchResponse } from './Responses';

export const TOKEN_PATH = /^\/api\/v1\/token\/([^/]+)$/;

/** The routes a JWT opens, by path and method, with the action each needs. Each is described in src/api/OpenApi.ts too */
export const ROUTES: { [path: string]: { [method: string]: Action } } = {
  '/api/v1/people/search': { POST: 'people:search' },
  '/api/v1/orgs': { GET: 'lists:read' },
  '/api/v1/roles': { GET: 'lists:read' }
};

const unauthorized = (error: string, message: string): LambdaFunctionUrlResult =>
  json(401, { error, message }, { 'WWW-Authenticate': 'Bearer' });

const rateLimited = (message: string, retryAfterSeconds: number): LambdaFunctionUrlResult =>
  json(429, { error: 'RATE_LIMITED', message }, { 'Retry-After': `${retryAfterSeconds}` });

/**
 * Deployed, the API Lambda can't be told its own URL (CloudFormation makes the Function URL after the function), so
 * it takes it from its requests: a Function URL event's domainName is the URL's host, set by Lambda, not the caller.
 * The JWTs it issues and checks name it as issuer and audience.
 */
const useOwnUrl = (event: LambdaFunctionUrlEvent): void => {
  const host = event.requestContext?.domainName;
  if (!process.env[API_URL] && isRunningInLambda() && host) {
    process.env[API_URL] = `https://${host}`;
  }
};

export const handler = async (event: LambdaFunctionUrlEvent): Promise<LambdaFunctionUrlResult> => {
  const path = (event.rawPath || '/').replace(/\/+$/, '') || '/';
  const method = event.requestContext.http.method.toUpperCase();
  try {
    await ServiceProvider.load();
    useOwnUrl(event);
    const tokenPath = path.match(TOKEN_PATH);
    if (tokenPath) {
      if (method !== 'GET') {
        return json(405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' }, { Allow: 'GET' });
      }
      return await exchangeResponse(event, tokenPath[1]);
    }
    const route = ROUTES[path];
    if (!route) {
      return json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` });
    }
    const action = route[method] ?? (method === 'HEAD' ? route.GET : undefined);
    if (!action) {
      return json(405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' }, { Allow: Object.keys(route).join(', ') });
    }

    const settings = ServiceProvider.getApiSettings();
    const jwt = bearerOf(headerOf(event, 'authorization'));
    if (!jwt) {
      return unauthorized('NO_TOKEN', 'Send a JWT from the token exchange: Authorization: Bearer <JWT>');
    }
    let claims;
    try {
      claims = verifyApiJwt(jwt, settings.key, { iss: settings.url, aud: settings.url });
    } catch (error) {
      if (error instanceof JwtRejected) {
        return unauthorized('INVALID_JWT', error.message);
      }
      throw error;
    }
    const limit = await checkRate(ServiceProvider.getRateStore(), claims.tid, new Date(), settings.requestsPerMinute);
    if (!limit.allowed) {
      return rateLimited(`More than ${settings.requestsPerMinute} requests this minute`, limit.retryAfterSeconds);
    }
    const known = ROLES.map(role => role.name);
    const actions = actionsOf(claims.roles.filter(role => known.includes(role)));
    const isSearch = path === '/api/v1/people/search';
    const response = actions.includes(action)
      ? isSearch ? await searchResponse(event, actions.includes('person:full')) : await picklistResponse(event, path === '/api/v1/orgs' ? 'orgs' : 'roles')
      : json(403, { error: 'FORBIDDEN', action, message: `The token's roles (${claims.roles.join(', ') || 'none'}) don't grant ${action}` });
    if (isSearch) {
      const status = response.statusCode;
      let body: unknown;
      try {
        body = JSON.parse(bodyOf(event) || '');
      } catch {
        body = undefined;
      }
      await record(ServiceProvider.getAuditStore(), {
        event: 'search', via: 'api', actor: claims.sub, tokenId: claims.tid, status,
        parameters: auditedParameters(body, ServiceProvider.getAuditMasker()), ...searchCounts(status, response.body),
        ...(status >= 300 && { detail: errorCodeOf(response.body) })
      });
    }
    return response;
  } catch (error) {
    console.error(`${method} ${path} failed: ${describe(error)}`);
    return json(500, { error: 'FAILED', message: 'The request failed' });
  }
};

/** The exchange's answer: the JWT as plain text, or a refusal as JSON */
const exchangeResponse = async (event: LambdaFunctionUrlEvent, rawUserId: string): Promise<LambdaFunctionUrlResult> => {
  let userId: string;
  try {
    userId = decodeURIComponent(rawUserId);
  } catch {
    return unauthorized('INVALID_TOKEN', 'The API token was refused');
  }
  const result = await exchange({
    authorization: headerOf(event, 'authorization'),
    userId,
    tokens: ServiceProvider.getTokenStore(),
    roles: ServiceProvider.getAccessStore(),
    rate: ServiceProvider.getRateStore(),
    knownRoles: ROLES.map(role => role.name),
    settings: ServiceProvider.getApiSettings(),
    now: new Date()
  });
  if (result.status !== 429 && result.owner) {
    await record(ServiceProvider.getAuditStore(), {
      event: 'token:exchange', via: 'api', actor: result.owner, tokenId: result.tokenId, status: result.status,
      ...(result.status !== 200 && { detail: result.error })
    });
  }
  if (result.status === 200) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, body: result.jwt };
  }
  return result.status === 429
    ? rateLimited(result.message, result.retryAfterSeconds ?? 60)
    : unauthorized(result.error, result.message);
};
