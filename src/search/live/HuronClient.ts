/**
 * A small read-only Huron client: GETs with a JWT from Huron's external-token exchange (integration-huron-person's
 * AuthToken), renewed before it expires and once on a 401.
 *
 * Why not integration-huron-person's ApiClientForJWT (which ReadPeople uses): on a failure it also logs part of Huron's
 * answer, which can hold a person's record. This client logs each request's URL and status only (RequestLog.ts), and puts
 * no URL in an error.
 */
import { AuthToken, TokenAuthConfig } from 'integration-huron-person';
import { SourceError } from '../Sources';
import { NoAnswer, loggedGet } from './RequestLog';

export type HuronClientConfig = TokenAuthConfig & { baseUrl: string; timeout?: number };

/** Renew the JWT this long before it expires */
const RENEW_BEFORE_MS = 60_000;
/** How long a JWT is assumed to last when its expiry can't be read */
const ASSUMED_LIFETIME_MS = 10 * 60_000;

/** When a JWT expires, from its exp claim (no verification: Huron issued it to us) */
export const jwtExpiry = (jwt: string, now: number = Date.now()): number => {
  try {
    const { exp } = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    return typeof exp === 'number' ? exp * 1000 : now + ASSUMED_LIFETIME_MS;
  } catch {
    return now + ASSUMED_LIFETIME_MS;
  }
};

export class HuronClient {
  private jwt?: { token: string; expires: number };
  /** An exchange under way, which requests made meanwhile wait for rather than starting their own */
  private exchanging?: Promise<string>;

  constructor(private readonly config: HuronClientConfig) {}

  private async token(renew: boolean): Promise<string> {
    if (!renew && this.jwt && this.jwt.expires - RENEW_BEFORE_MS > Date.now()) {
      return this.jwt.token;
    }
    this.exchanging ??= this.exchange().finally(() => {
      this.exchanging = undefined;
    });
    return this.exchanging;
  }

  private async exchange(): Promise<string> {
    let token: string;
    try {
      token = await new AuthToken(this.config).authenticate();
    } catch (error) {
      // An Axios error carries the external token in its request headers: keep only the status
      const status = (error as { response?: { status?: number } })?.response?.status;
      throw new SourceError('huron', status, `Huron refused the service's external token${status ? ` (HTTP ${status})` : ''}`);
    }
    this.jwt = { token, expires: jwtExpiry(token) };
    return token;
  }

  /** GET a path and query (already encoded), as JSON; undefined for a 404 */
  async get<T>(pathAndQuery: string): Promise<T | undefined> {
    const url = `${this.config.baseUrl.replace(/\/$/, '')}${pathAndQuery}`;
    for (let attempt = 0; ; attempt++) {
      const token = await this.token(attempt > 0);
      let response: Response;
      try {
        response = await loggedGet('Huron', url, { Authorization: `Bearer ${token}`, Accept: 'application/json' }, this.config.timeout ?? 30000);
      } catch (error) {
        throw error instanceof NoAnswer ? new SourceError('huron', undefined, `Huron ${error.reason}`) : error;
      }
      if (response.status === 401 && attempt === 0) {
        continue;
      }
      if (response.status === 404) {
        return undefined;
      }
      if (!response.ok) {
        throw new SourceError('huron', response.status, `Huron answered HTTP ${response.status}`);
      }
      return await response.json() as T;
    }
  }
}
