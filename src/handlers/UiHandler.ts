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
 * - `/api/access[/{person}]`: who holds which roles (access:admin, src/handlers/AccessRoutes.ts);
 * - `/api/tokens[/{tokenId}]`: API tokens (tokens:own; tokens:all for others', src/handlers/TokenRoutes.ts).
 * The audit trail comes in a later phase.
 */
import { Access } from '../authorization/Gate';
import { ADMIN_ROLE, ROLES } from '../authorization/Roles';
import { Principal } from '../platform/authorization/Principal';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { verifyOrigin } from '../platform/handlers/OriginVerification';
import { Authenticator } from '../platform/services/Authentication';
import { ServiceProvider } from '../services/ServiceProvider';
import { SAMPLE_USERS } from '../services/offline/SampleUsers';
import { AccessRoutes } from './AccessRoutes';
import { JSON_HEADERS, bodyOf, describe, html, json, picklistResponse, searchResponse } from './Responses';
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
      return await searchResponse(event, access.may('person:full'));
    }
    if (path === '/api/orgs' || path === '/api/roles') {
      return await picklistResponse(event, path === '/api/orgs' ? 'orgs' : 'roles');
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
    principal: principal.buPrincipal,
    tokens: access.may('tokens:own'),
    admin: access.may('access:admin'),
    roles: access.may('access:admin') ? ROLES.map(role => ({ name: role.name, description: role.description })) : []
  };
  return ServiceProvider.getTemplates().renderPage(view, pageData);
};

const escape = (value: string): string => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
