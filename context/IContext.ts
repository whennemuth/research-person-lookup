import { IContext as ShibSpContext } from 'shibboleth-sp-at-edge';

/**
 * A landscape's context: the `shibboleth-sp-at-edge` construct's settings (stack id, account, region, tags, DNS,
 * origin, Shibboleth) plus this app's own. One file per landscape, `context/<landscape>.context.json`, git-ignored;
 * `context/example.context.json` holds placeholder values only.
 *
 * The stack is named `${STACK_ID}-${TAGS.Landscape}` (lib/StackName.ts), at most 25 characters.
 */
export type IContext = ShibSpContext & {
  /** The API's per-token rate limit */
  RATE_LIMIT?: RateLimitSettings;
  /** The API's JWTs, issued by the token exchange */
  API_AUTH?: ApiAuthSettings;
};

export type RateLimitSettings = {
  /** Requests a minute per API token, exchanges included (default 60) */
  requestsPerMinute?: number;
};

export type ApiAuthSettings = {
  /** How long an exchanged JWT lasts (default 60), never past its API token's own expiry */
  jwtLifetimeMinutes?: number;
};

export const DEFAULT_REQUESTS_PER_MINUTE = 60;
export const DEFAULT_JWT_LIFETIME_MINUTES = 60;
