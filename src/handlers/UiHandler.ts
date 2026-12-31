/**
 * The UI Lambda's handler: the page and its /api routes, for signed-in users (behind CloudFront and the sign-in edge
 * functions when deployed; behind the local sign-in on the local server).
 *
 * Every request passes, in order: origin verification (it came through CloudFront), the sign-in (the edge functions'
 * JWT, verified), and the gate (src/authorization/Gate.ts: the action the route needs, deny by default). Then:
 * - `GET /`: the page, its tabs by role (with "Your role", the role guides: src/templates/Guides.ts), or the no-access
 *   page;
 * - `GET /api/me`: who is asking, their roles and actions;
 * - `POST /api/search`: the showcase's search (people:search; whole records with person:full);
 * - `GET /api/orgs`, `GET /api/roles`: the picklists, with an ETag (lists:read);
 * - `GET /api/openapi.json`: the API's specification, for the API tab (people:search, src/api/v1/OpenApi.ts);
 * - `/api/access[/{person}]`: who holds which roles (access:admin, src/handlers/AccessRoutes.ts);
 * - `/api/tokens[/{tokenId}]`: API tokens (tokens:own; tokens:all for others', src/handlers/TokenRoutes.ts);
 * - `GET /api/audit`: the audit trail, newest first (audit:read; `?actor=&event=&limit=&cursor=`).
 * The page's search, picklists and specification are version 1's of the API (the imports from src/api/v1/): the
 * page shows developers the API request its form makes, so it follows a version of the API, chosen here.
 *
 * Searches, token issues and revocations, and role changes are recorded in the audit trail once answered, refusals
 * included (src/audit/Audit.ts).
 */
import { openApiDocument } from '../api/v1/OpenApi';
import { SEARCH_CEILING, answerPeopleSearch, auditPeopleSearch } from '../api/v1/PeopleSearch';
import { MAX_PAGE_SIZE, MAX_ROLES } from '../api/v1/PeopleSearchRequest';
import { answerPicklist } from '../api/v1/Picklists';
import { errorCodeOf, record } from '../audit/Audit';
import { AUDIT_EVENTS, AuditError, AuditEvent } from '../audit/AuditStore';
import { Access } from '../authorization/Gate';
import { ADMIN_ROLE, ROLES } from '../authorization/Roles';
import { Principal } from '../platform/authorization/Principal';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { verifyOrigin } from '../platform/handlers/OriginVerification';
import { Authenticator } from '../platform/services/Authentication';
import { ServiceProvider } from '../services/ServiceProvider';
import { SAMPLE_USERS } from '../services/offline/SampleUsers';
import { guidesFor } from '../templates/Guides';
import { AccessRoutes } from './AccessRoutes';
import { bodyOf, describe, html, json } from './Responses';
import { TokenRoutes } from './TokenRoutes';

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
    await ServiceProvider.load();
  } catch (error) {
    console.error(`The service secret could not be read: ${describe(error)}`);
    return path.startsWith('/api/')
      ? json(500, { error: 'FAILED', message: 'The service is not configured' })
      : html(500, '<!doctype html><title>Something went wrong</title><p>Something went wrong. Try again in a moment.</p>');
  }
  const response = await answer(event, method, path, principal);
  await audit(event, method, path, principal.buPrincipal!, response);
  return response;
};

const answer = async (event: LambdaFunctionUrlEvent, method: string, path: string, principal: Principal): Promise<LambdaFunctionUrlResult> => {
  try {
    const { access, refusal } = await ServiceProvider.getGate().check(method, path, principal);
    if (refusal) {
      return json(refusal.status, refusal.body, refusal.headers);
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
      return await answerPeopleSearch(event, { fullRecords: access.may('person:full') });
    }
    if (path === '/api/orgs' || path === '/api/roles') {
      return await answerPicklist(event, path === '/api/orgs' ? 'orgs' : 'roles');
    }
    if (path === '/api/openapi.json') {
      return json(200, openApiDocument(apiUrlOrNone()));
    }
    if (path === '/api/access' || path.startsWith('/api/access/')) {
      const answer = await new AccessRoutes(ServiceProvider.getAccessStore())
        .answer({ method, path, body: bodyOf(event), assignedBy: principal.buPrincipal! });
      return json(answer.status, answer.body);
    }
    if (path === '/api/tokens' || path.startsWith('/api/tokens/')) {
      const answer = await new TokenRoutes(ServiceProvider.getTokenStore(), ServiceProvider.apiUrl())
        .answer({ method, path, body: bodyOf(event), access });
      return json(answer.status, answer.body);
    }
    if (path === '/api/audit') {
      return await auditResponse(event);
    }
    if (method === 'GET' && path === '/') {
      return html(200, await page(access));
    }
  } catch (error) {
    console.error(`${method} ${path} failed: ${describe(error)}`);
    return path.startsWith('/api/')
      ? json(500, { error: 'FAILED', message: 'The request failed' })
      : html(500, '<!doctype html><title>Something went wrong</title><p>Something went wrong. Try again in a moment.</p>');
  }
  return path.startsWith('/api/')
    ? json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` })
    : html(404, `<!doctype html><title>Not found</title><p>Nothing at ${escape(path)}.</p><p><a href="/">Back to the app</a></p>`);
};

/** Which event a request is, if the audit records it */
const auditedEvent = (method: string, path: string): AuditEvent | undefined => {
  if (method === 'POST' && path === '/api/search') {
    return 'search';
  }
  if (method === 'POST' && path === '/api/tokens') {
    return 'token:issue';
  }
  if (method === 'DELETE' && path.startsWith('/api/tokens/')) {
    return 'token:revoke';
  }
  if ((method === 'PUT' || method === 'DELETE') && path.startsWith('/api/access/')) {
    return 'access:change';
  }
  return undefined;
};

const parsed = (text: string | undefined): any => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
};

/** Record an audited request once answered, refused or not */
const audit = async (event: LambdaFunctionUrlEvent, method: string, path: string, actor: string, response: LambdaFunctionUrlResult): Promise<void> => {
  const kind = auditedEvent(method, path);
  if (!kind) {
    return;
  }
  const status = response.statusCode;
  const answered = parsed(response.body);
  const succeeded = status >= 200 && status < 300;
  const base = { event: kind, via: 'ui' as const, actor, status, ...(!succeeded && { detail: errorCodeOf(response.body) }) };
  const tail = path.slice(path.lastIndexOf('/') + 1);
  const store = ServiceProvider.getAuditStore();
  switch (kind) {
    case 'search':
      return record(store, {
        ...base, ...auditPeopleSearch(event, response, ServiceProvider.getAuditMasker())
      });
    case 'token:issue':
      return record(store, { ...base, ...(answered?.issued?.tokenId && { target: answered.issued.tokenId }) });
    case 'token:revoke':
      return record(store, { ...base, target: tail });
    case 'access:change': {
      let person = tail;
      try {
        person = decodeURIComponent(tail);
      } catch {
        // Kept as sent
      }
      return record(store, {
        ...base,
        target: typeof answered?.principal === 'string' ? answered.principal : person,
        ...(succeeded && Array.isArray(answered?.roles) && { detail: `roles=${answered.roles.join(',') || 'none'}` })
      });
    }
  }
};

/** The audit trail, newest first: `?actor=<person>&event=<event>&limit=<1-100>&cursor=<from the last page>` */
const auditResponse = async (event: LambdaFunctionUrlEvent): Promise<LambdaFunctionUrlResult> => {
  const query = new URLSearchParams(event.rawQueryString ?? '');
  const limit = query.get('limit');
  try {
    const page = await ServiceProvider.getAuditStore().list({
      actor: query.get('actor') || undefined,
      event: query.get('event') || undefined,
      limit: limit ? Number(limit) : undefined,
      cursor: query.get('cursor') || undefined
    });
    return json(200, { ...page, events: AUDIT_EVENTS });
  } catch (error) {
    if (error instanceof AuditError) {
      return json(400, { error: error.code, message: error.message });
    }
    throw error;
  }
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
  // The page opens on the first tab. The service is mainly for programs, so that is the API, and Search, its showcase, is
  // last.
  const tabs = [
    access.may('people:search') && { id: 'api', label: 'API' },
    access.may('tokens:own') && { id: 'tokens', label: 'API tokens' },
    access.may('access:admin') && { id: 'admin', label: 'Administration' },
    roles.length > 0 && { id: 'role', label: 'Your role' },
    access.may('people:search') && { id: 'showcase', label: 'Search' }
  ].filter(Boolean);
  const templates = ServiceProvider.getTemplates();
  const guides = roles.length ? guidesFor(roles, templates.guides()) : [];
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
    audit: access.may('audit:read'),
    guides,
    switcher
  };
  const pageData = {
    principal: principal.buPrincipal,
    showcase: access.may('people:search'),
    fullRecords: access.may('person:full'),
    apiUrl: apiUrlOrNone(),
    limits: { ceiling: SEARCH_CEILING, maxRoles: MAX_ROLES, pageSize: MAX_PAGE_SIZE },
    tokens: access.may('tokens:own'),
    admin: access.may('access:admin'),
    audit: access.may('audit:read'),
    roles: access.may('access:admin') ? ROLES.map(role => ({ name: role.name, description: role.description, actions: [...role.actions] })) : [],
    guides: guides.length > 0
  };
  return templates.renderPage(view, pageData);
};

/** The API's URL for the showcase's request display and the specification, or none where it isn't set */
const apiUrlOrNone = (): string | undefined => {
  try {
    return ServiceProvider.apiUrl();
  } catch {
    return undefined;
  }
};

const escape = (value: string): string => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
