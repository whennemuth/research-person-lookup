/**
 * The token exchange: `GET /api/v1/token/{userId}` with `Authorization: Bearer <API token>` answers a JWT as plain
 * text, the shape of Huron's external-token exchange, so integration-huron-person's AuthToken works against it
 * (baseUrl: the API's URL, loginSvcPath: /api/v1/token/).
 *
 * A token that doesn't verify (malformed, unknown, wrong secret) gets one refusal that says no more. Once the secret
 * is proven, the caller holds the token, so the refusal names why: revoked, expired, another user's, or an owner who
 * no longer holds a role allowing API tokens. Only a proven token counts against the rate limit, so no one can spend
 * another's. A refusal of a token that exists carries its id and owner, for the audit, never in the response.
 */
import { actionsOf } from '../authorization/Roles';
import { RoleSource } from '../authorization/Gate';
import { PrincipalResolver } from '../platform/authorization/Principal';
import { ApiSigningKey, signApiJwt } from './ApiJwt';
import { TokenStore, parseToken, secretMatches, statusOf } from './ApiTokens';
import { RateStore, checkRate } from './RateLimit';

/** What the API needs to sign and check its JWTs */
export type ApiSettings = {
  /** The API's URL: the JWTs' issuer and audience */
  url: string;
  jwtLifetimeMinutes: number;
  key: ApiSigningKey;
  requestsPerMinute: number;
};

export const DEFAULT_JWT_LIFETIME_MINUTES = 60;

/** Why an exchange is refused (the rate limit aside) */
export type ExchangeErrorCode = 'INVALID_TOKEN' | 'TOKEN_REVOKED' | 'TOKEN_EXPIRED' | 'WRONG_USER' | 'NO_API_ROLE';

export type ExchangeResult =
  | { status: 200; jwt: string; owner: string; tokenId: string }
  | { status: 401 | 429; error: ExchangeErrorCode | 'RATE_LIMITED'; message: string; retryAfterSeconds?: number; tokenId?: string; owner?: string };

const REFUSED = { status: 401, error: 'INVALID_TOKEN', message: 'The API token was refused' } as const;

/** The bearer value of an Authorization header */
export const bearerOf = (authorization: string | undefined): string | undefined =>
  authorization?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];

export const exchange = async (params: {
  authorization?: string;
  userId: string;
  tokens: TokenStore;
  roles: RoleSource;
  rate: RateStore;
  knownRoles: string[];
  settings: ApiSettings;
  now: Date;
}): Promise<ExchangeResult> => {
  const { tokens, roles, rate, knownRoles, settings, now } = params;
  const parsed = parseToken(bearerOf(params.authorization) ?? '');
  if (!parsed) {
    return REFUSED;
  }
  const record = await tokens.get(parsed.tokenId);
  if (!record) {
    return REFUSED;
  }
  const { tokenId, owner } = record;
  if (!secretMatches(parsed.secret, record)) {
    return { ...REFUSED, tokenId, owner };
  }
  const limit = await checkRate(rate, tokenId, now, settings.requestsPerMinute);
  if (!limit.allowed) {
    return { status: 429, error: 'RATE_LIMITED', message: `More than ${settings.requestsPerMinute} requests this minute`, retryAfterSeconds: limit.retryAfterSeconds, tokenId, owner };
  }
  const status = statusOf(record, now);
  if (status !== 'active') {
    return { status: 401, error: status === 'revoked' ? 'TOKEN_REVOKED' : 'TOKEN_EXPIRED', message: `The API token is ${status}`, tokenId, owner };
  }
  const user = PrincipalResolver.resolve(params.userId);
  if (!user.ok || user.buPrincipal !== record.owner) {
    return { status: 401, error: 'WRONG_USER', message: 'The API token is not this user\'s', tokenId, owner };
  }
  const ownerRoles = (await roles.getRoles(record.owner)).filter(role => knownRoles.includes(role));
  if (!actionsOf(ownerRoles).includes('tokens:own')) {
    return { status: 401, error: 'NO_API_ROLE', message: 'The token\'s owner no longer holds a role allowing API tokens', tokenId, owner };
  }
  await tokens.update(tokenId, { lastUsedAt: now.toISOString() });
  const iat = Math.floor(now.getTime() / 1000);
  const lifetimeEnd = iat + settings.jwtLifetimeMinutes * 60;
  const tokenEnd = record.expiresAt ? Math.floor(Date.parse(record.expiresAt) / 1000) : Infinity;
  const jwt = signApiJwt({
    sub: record.owner, tid: tokenId, roles: ownerRoles, iat, exp: Math.min(lifetimeEnd, tokenEnd), iss: settings.url, aud: settings.url
  }, settings.key);
  return { status: 200, jwt, owner: record.owner, tokenId };
};
