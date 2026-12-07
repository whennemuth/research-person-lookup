/**
 * The UI Lambda's handler: the page and its /api routes, for signed-in users (behind CloudFront and the sign-in edge
 * functions when deployed; behind the local sign-in on the local server).
 *
 * A placeholder so far: it proves the sign-in, the claims check and the role lookup, shows who is signed in, their
 * roles and which sources the search asks, answers the showcase's search (POST /api/search) and serves the picklists
 * (GET /api/orgs, /api/roles). The showcase, tokens and administration tabs, the templates, origin verification and the
 * role gate replace it in later phases.
 */
import { Principal } from '../platform/authorization/Principal';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { Authenticator } from '../platform/services/Authentication';
import { OrgIndex, RoleIndex } from '../search/Lists';
import { SearchError } from '../search/SearchError';
import { ServiceProvider } from '../services/ServiceProvider';
import { SAMPLE_USERS } from '../services/offline/SampleUsers';

/** Offline only: the user switcher's path (answered by the local sign-in, scripts/LocalSignIn.ts) */
const SWITCH_USER_PATH = '/local/switch-user';

export const handler = async (event: LambdaFunctionUrlEvent): Promise<LambdaFunctionUrlResult> => {
  const authenticator = new Authenticator(event);
  if (!authenticator.isAuthenticated) {
    return authenticator.getLoginResponse();
  }
  const principal = Principal.fromClaims(authenticator.user);
  const path = event.rawPath || '/';
  const method = event.requestContext.http.method.toUpperCase();

  if (principal.isAnonymous) {
    return path.startsWith('/api/')
      ? json(401, { error: 'NOT_SIGNED_IN', message: 'No verified sign-in' })
      : html(401, page('Not signed in', '<p>Your sign-in could not be verified. Reload the page to sign in again.</p>'));
  }
  const roles = await ServiceProvider.getRoleLookup().rolesOf(principal.buPrincipal!);

  if (method === 'GET' && path === '/api/me') {
    return json(200, {
      buPrincipal: principal.buPrincipal,
      name: principal.label,
      roles,
      landscape: ServiceProvider.landscape(),
      sources: ServiceProvider.sources()
    });
  }
  if (method === 'POST' && path === '/api/search') {
    return search(event, roles);
  }
  if (method === 'GET' && (path === '/api/orgs' || path === '/api/roles')) {
    return picklist(event, path === '/api/orgs' ? 'orgs' : 'roles', roles);
  }
  if (method === 'GET' && path === '/') {
    return html(200, homePage(principal, roles));
  }
  return path.startsWith('/api/')
    ? json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` })
    : html(404, page('Not found', `<p>Nothing at ${escape(path)}.</p><p><a href="/">Back to the app</a></p>`));
};

/** Roles allowed a person's whole record (the person:full action); every role may search */
const FULL_RECORD_ROLES = ['ApiUser', 'Admin'];

/**
 * The showcase's search: the JSON body's parameters, answered by the search core. Any role may search, and ApiUser and
 * Admin see whole records (Phase 4's role gate takes this over). The body never reaches a log line.
 */
const search = async (event: LambdaFunctionUrlEvent, roles: string[]): Promise<LambdaFunctionUrlResult> => {
  if (!roles.length) {
    return json(403, { error: 'NO_ACCESS', message: 'You have no role in this service' });
  }
  let body: unknown;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;
    body = JSON.parse(raw || '{}');
  } catch {
    return json(400, { error: 'INVALID_SEARCH', message: 'The search must be a JSON object of parameters' });
  }
  try {
    const service = await ServiceProvider.getSearchService();
    return json(200, await service.search(body, { fullRecords: roles.some(role => FULL_RECORD_ROLES.includes(role)) }));
  } catch (error) {
    if (error instanceof SearchError) {
      return json(error.status, error.toBody());
    }
    console.error(`Search failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`);
    return json(500, { error: 'SEARCH_FAILED', message: 'The search failed' });
  }
};

/**
 * A picklist: Huron's units (`orgs`) or roles, sorted by name, with an ETag, so a browser holding the current list gets
 * a 304. Any role may read them (Phase 4's role gate takes this over).
 */
const picklist = async (event: LambdaFunctionUrlEvent, list: 'orgs' | 'roles', roles: string[]): Promise<LambdaFunctionUrlResult> => {
  if (!roles.length) {
    return json(403, { error: 'NO_ACCESS', message: 'You have no role in this service' });
  }
  let index: OrgIndex | RoleIndex;
  try {
    const lists = ServiceProvider.getLists();
    index = list === 'orgs' ? await lists.orgs() : await lists.roles();
  } catch (error) {
    console.error(`Reading the ${list} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`);
    return json(503, { error: 'LISTS_UNAVAILABLE', message: `The ${list === 'orgs' ? 'units' : 'roles'} could not be read` });
  }
  const cacheHeaders = { ETag: index.etag, 'Cache-Control': 'private, no-cache' };
  const held = (event.headers?.['if-none-match'] ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  if (held.includes(index.etag) || held.includes('*')) {
    return { statusCode: 304, headers: cacheHeaders };
  }
  const entries = [...index.entries].sort((a, b) => a.name.localeCompare(b.name) || a.hrn.localeCompare(b.hrn));
  return { ...json(200, { [list]: entries }), headers: { 'Content-Type': 'application/json', ...cacheHeaders } };
};

const homePage = (principal: Principal, roles: string[]): string => {
  const sources = ServiceProvider.sources();
  const landscape = ServiceProvider.landscape();
  const sourceLabel = sources === 'live'
    ? `<strong>live</strong>: the ${escape(landscape)} landscape's CDM and Huron`
    : '<strong>sample</strong>: fictional people, no AWS access';
  const access = roles.length
    ? `<p>Your roles: <strong>${roles.map(escape).join(', ')}</strong>.</p>
       <p>The showcase, tokens and administration tabs are not built yet.</p>`
    : `<p><strong>You have no access to this service.</strong> Ask an Admin of the service to give you a role.</p>`;
  const switcher = ServiceProvider.isOffline() && process.env.LOCAL_USER_SWITCHER === 'true'
    ? `<h2>Sign in as a sample user (local only)</h2>
       <ul>${SAMPLE_USERS.map(user =>
         `<li><a href="${SWITCH_USER_PATH}?user=${encodeURIComponent(user.buPrincipal)}">${escape(user.givenName)} ${escape(user.surname)}</a>
          (${escape(user.buPrincipal)}, ${escape(user.about)})</li>`).join('')}</ul>`
    : '';
  return page('Research person lookup', `
    <p class="bar">Signed in as <strong data-principal="${escape(principal.buPrincipal ?? '')}">${escape(principal.label)}</strong>
      &middot; landscape <strong>${escape(landscape)}</strong> &middot; sources: ${sourceLabel}
      &middot; <a href="/logout">Sign out</a></p>
    ${access}
    ${switcher}`);
};

const page = (title: string, body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font-family: system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #222; }
  h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  .bar { background: #f3f3f3; border-radius: 6px; padding: .5rem .75rem; }
</style></head>
<body><h1>${escape(title)}</h1>${body}</body></html>`;

const escape = (value: string): string => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const html = (statusCode: number, body: string): LambdaFunctionUrlResult => ({
  statusCode, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body
});

const json = (statusCode: number, body: unknown): LambdaFunctionUrlResult => ({
  statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body)
});
