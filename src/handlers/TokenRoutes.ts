/**
 * The tokens tab's routes, behind the gate's tokens:own:
 * - `GET /api/tokens`: the user's tokens (with tokens:all, everyone's), and the API's URL;
 * - `POST /api/tokens` `{ label, expiresAt? }`: issue one. The answer holds the token itself, the only time it is
 *   given: only a hash of its secret is kept;
 * - `DELETE /api/tokens/{tokenId}`: revoke one of the user's (with tokens:all, anyone's). Someone else's token is
 *   answered as not found to a user without tokens:all, so its existence isn't revealed.
 * A token is never deleted: a revoked one stays listed, revoked. Refusals are `{ error, message }`.
 */
import { TokenStore, newToken, viewOf } from '../api/ApiTokens';
import { Access } from '../authorization/Gate';

export type TokenResponse = { status: number; body: Record<string, unknown> };

/** The most unrevoked, unexpired tokens one person may hold (rotating: issue a new one, then revoke the old) */
export const MAX_ACTIVE_TOKENS = 10;
export const MAX_LABEL_LENGTH = 100;

const TOKEN_PATH = /^\/api\/tokens\/([0-9a-f]{16})$/;

const refuse = (status: number, error: string, message: string): TokenResponse => ({ status, body: { error, message } });

/** An expiry the caller gave: a date (the end of that day, UTC) or a date and time, in the future; or a refusal */
export const parseExpiry = (value: unknown, now: Date): { expiresAt?: string } | TokenResponse => {
  if (value === undefined || value === null || value === '') {
    return {};
  }
  if (typeof value !== 'string') {
    return refuse(400, 'INVALID_REQUEST', 'expiresAt must be a date (YYYY-MM-DD) or a date and time');
  }
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) {
    return refuse(400, 'INVALID_REQUEST', 'expiresAt must be a date (YYYY-MM-DD) or a date and time');
  }
  if (time <= now.getTime()) {
    return refuse(400, 'INVALID_REQUEST', 'expiresAt must be in the future');
  }
  return { expiresAt: new Date(time).toISOString() };
};

export class TokenRoutes {
  constructor(private readonly store: TokenStore, private readonly apiUrl: string, private readonly now: () => Date = () => new Date()) {}

  async answer(request: { method: string; path: string; body?: string; access: Access }): Promise<TokenResponse> {
    const { method, path, body, access } = request;
    const user = access.principal.buPrincipal!;
    const seesAll = access.may('tokens:all');
    if (path === '/api/tokens') {
      if (method === 'POST') {
        return this.issue(user, body);
      }
      const records = seesAll ? await this.store.all() : await this.store.ofOwner(user);
      const now = this.now();
      return { status: 200, body: { apiUrl: this.apiUrl, tokens: records.map(record => viewOf(record, now)), all: seesAll } };
    }
    const tokenId = path.match(TOKEN_PATH)?.[1];
    if (!tokenId || method !== 'DELETE') {
      return refuse(404, 'NOT_FOUND', 'No such token');
    }
    const record = await this.store.get(tokenId);
    if (!record || (record.owner !== user && !seesAll)) {
      return refuse(404, 'NOT_FOUND', 'No such token');
    }
    if (!record.revokedAt) {
      await this.store.update(tokenId, { revokedAt: this.now().toISOString(), revokedBy: user });
    }
    return { status: 200, body: { token: viewOf((await this.store.get(tokenId))!, this.now()) } };
  }

  private async issue(owner: string, body?: string): Promise<TokenResponse> {
    let parsed: any;
    try {
      parsed = JSON.parse(body || '');
    } catch {
      return refuse(400, 'INVALID_REQUEST', 'The request body must be JSON: { "label": "...", "expiresAt": "YYYY-MM-DD" }');
    }
    const label = typeof parsed?.label === 'string' ? parsed.label.trim() : '';
    if (!label || label.length > MAX_LABEL_LENGTH) {
      return refuse(400, 'INVALID_REQUEST', `Give the token a label of 1 to ${MAX_LABEL_LENGTH} characters, to tell it apart`);
    }
    const now = this.now();
    const expiry = parseExpiry(parsed.expiresAt, now);
    if ('status' in expiry) {
      return expiry;
    }
    const active = (await this.store.ofOwner(owner)).filter(record => viewOf(record, now).status === 'active');
    if (active.length >= MAX_ACTIVE_TOKENS) {
      return refuse(409, 'TOO_MANY_TOKENS', `You hold ${active.length} active tokens, the most allowed: revoke one first`);
    }
    const { token, record } = newToken({ owner, label, ...expiry, now });
    await this.store.put(record);
    return { status: 201, body: { token, issued: viewOf(record, now) } };
  }
}
