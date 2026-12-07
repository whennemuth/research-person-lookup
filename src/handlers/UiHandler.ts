/**
 * The UI Lambda's handler: the page and its /api routes, for signed-in users (behind CloudFront and the sign-in edge
 * functions when deployed; behind the local sign-in on the local server).
 *
 * Every request passes, in order: origin verification (it came through CloudFront), the sign-in (the edge functions'
 * JWT, verified), and the gate (src/authorization/Gate.ts: the action the route needs, deny by default). Then:
 * - `GET /`: the page, its tabs by role, or the no-access page;
 * - `GET /api/me`: who is asking, their roles and actions;
 * - `POST /api/search`: the showcase's search (people:search; whole records with person:full);
 * - `GET /api/orgs`, `GET /api/roles`: the picklists, with an ETag (lists:read);
 * - `/api/access[/{person}]`: who holds which roles (access:admin, src/handlers/AccessRoutes.ts).
 * The tokens and the audit trail come in later phases.
 */
import { Access } from '../authorization/Gate';
import { ADMIN_ROLE, ROLES } from '../authorization/Roles';
import { Principal } from '../platform/authorization/Principal';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { verifyOrigin } from '../platform/handlers/OriginVerification';
import { Authenticator } from '../platform/services/Authentication';
import { OrgIndex, RoleIndex } from '../search/Lists';
import { SearchError } from '../search/SearchError';
import { ServiceProvider } from '../services/ServiceProvider';
import { SAMPLE_USERS } from '../services/offline/SampleUsers';
import { AccessRoutes } from './AccessRoutes';

/** Offline only: the user switcher's path (answered by the local sign-in, scripts/LocalSignIn.ts) */
const SWITCH_USER_PATH = '/local/switch-user';

/** Whom the no-access page tells a user to ask, when set (else the service's Admins, by buPrincipal) */
export const ACCESS_CONTACT = 'ACCESS_CONTACT';

export const handler = async (event: LambdaFunctionUrlEvent): Promise<LambdaFunctionUrlResult> => {
  const refused = verifyOrigin(event);
  if (refused) {
    return refused;
  }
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
      : html(401, '<!doctype html><title>Not signed in</title><p>Your sign-in could not be verified. Reload the page to sign in again.</p>');
  }

  try {
    const { access, refusal } = await ServiceProvider.getGate().check(method, path, principal);
    if (refusal) {
      return { ...json(refusal.status, refusal.body), headers: { ...JSON_HEADERS, ...(refusal.headers ?? {}) } };
    }
    if (path === '/api/me') {
      return json(200, {
        buPrincipal: principal.buPrincipal,
        name: principal.label,
        roles: access.roles,
        actions: access.actions,
        landscape: ServiceProvider.landscape(),
        sources: ServiceProvider.sources()
      });
    }
    if (path === '/api/search') {
      return await search(event, access);
    }
    if (path === '/api/orgs' || path === '/api/roles') {
      return await picklist(event, path === '/api/orgs' ? 'orgs' : 'roles');
    }
    if (path === '/api/access' || path.startsWith('/api/access/')) {
      const answer = await new AccessRoutes(ServiceProvider.getAccessStore())
        .answer({ method, path, body: bodyOf(event), assignedBy: principal.buPrincipal! });
      return json(answer.status, answer.body);
    }
    if (method === 'GET' && path === '/') {
      return html(200, await page(access));
    }
  } catch (error) {
    console.error(`${method} ${path} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`);
    return path.startsWith('/api/')
      ? json(500, { error: 'FAILED', message: 'The request failed' })
      : html(500, '<!doctype html><title>Something went wrong</title><p>Something went wrong. Try again in a moment.</p>');
  }
  return path.startsWith('/api/')
    ? json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` })
    : html(404, `<!doctype html><title>Not found</title><p>Nothing at ${escape(path)}.</p><p><a href="/">Back to the app</a></p>`);
};

const bodyOf = (event: LambdaFunctionUrlEvent): string | undefined =>
  event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;

/** The showcase's search: the JSON body's parameters, answered by the search core. The body never reaches a log line. */
const search = async (event: LambdaFunctionUrlEvent, access: Access): Promise<LambdaFunctionUrlResult> => {
  let body: unknown;
  try {
    body = JSON.parse(bodyOf(event) || '{}');
  } catch {
    return json(400, { error: 'INVALID_SEARCH', message: 'The search must be a JSON object of parameters' });
  }
  try {
    const service = await ServiceProvider.getSearchService();
    return json(200, await service.search(body, { fullRecords: access.may('person:full') }));
  } catch (error) {
    if (error instanceof SearchError) {
      return json(error.status, error.toBody());
    }
    console.error(`Search failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`);
    return json(500, { error: 'SEARCH_FAILED', message: 'The search failed' });
  }
};

/** A picklist: Huron's units (`orgs`) or roles, sorted by name, with an ETag, so a browser holding it gets a 304 */
const picklist = async (event: LambdaFunctionUrlEvent, list: 'orgs' | 'roles'): Promise<LambdaFunctionUrlResult> => {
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
  return { statusCode: 200, headers: { 'Content-Type': 'application/json', ...cacheHeaders }, body: JSON.stringify({ [list]: entries }) };
};

/** Whom a user without a role should ask: ACCESS_CONTACT, else the service's Admins */
const contact = async (): Promise<string> => {
  if (process.env[ACCESS_CONTACT]) {
    return process.env[ACCESS_CONTACT]!;
  }
  const admins = await ServiceProvider.getAccessStore().holdersOf(ADMIN_ROLE);
  return admins.length ? `an Admin of the service (${admins.join(', ')})` : 'an Admin of the service';
};

const page = async (access: Access): Promise<string> => {
  const { principal, roles } = access;
  const tabs = [
    access.may('people:search') && { id: 'showcase', label: 'Search' },
    access.may('tokens:own') && { id: 'tokens', label: 'API tokens' },
    access.may('access:admin') && { id: 'admin', label: 'Administration' }
  ].filter(Boolean);
  const switcher = ServiceProvider.isOffline() && process.env.LOCAL_USER_SWITCHER === 'true'
    ? SAMPLE_USERS.map(user => ({
      href: `${SWITCH_USER_PATH}?user=${encodeURIComponent(user.buPrincipal)}`,
      name: `${user.givenName} ${user.surname}`,
      principal: user.buPrincipal,
      about: user.about
    }))
    : [];
  const view = {
    principal: principal.buPrincipal,
    name: principal.label,
    roles,
    rolesText: `your role${roles.length === 1 ? '' : 's'}: ${roles.join(', ')}`,
    landscape: ServiceProvider.landscape(),
    live: ServiceProvider.sources() === 'live',
    noAccess: roles.length === 0,
    contact: roles.length ? '' : await contact(),
    tabs,
    showcase: access.may('people:search'),
    fullRecords: access.may('person:full'),
    tokens: access.may('tokens:own'),
    admin: access.may('access:admin'),
    switcher
  };
  const pageData = {
    admin: access.may('access:admin'),
    roles: access.may('access:admin') ? ROLES.map(role => ({ name: role.name, description: role.description })) : []
  };
  return ServiceProvider.getTemplates().renderPage(view, pageData);
};

const escape = (value: string): string => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

const html = (statusCode: number, body: string): LambdaFunctionUrlResult => ({ statusCode, headers: HTML_HEADERS, body });

const json = (statusCode: number, body: unknown): LambdaFunctionUrlResult => ({ statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) });
