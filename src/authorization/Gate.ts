/**
 * The one gate every UI request passes before it is routed: deny by default. Adapted from the fargate dashboard's
 * RoutePermissions.ts, Authorizer.ts and RequestGate.ts (integration-huron-person-fargate/dashboard/src/
 * authorization/), without its public mode and impersonation: every route here needs a signed-in user, and every
 * /api route but /api/me an action one of their roles grants.
 */
import { Principal } from '../platform/authorization/Principal';
import { Action, actionsOf } from './Roles';

/**
 * What a request needs:
 * - `page`: a page (anything outside /api/), which needs only a sign-in; the page itself tells a user without a role
 *   that they have no access;
 * - `signed-in`: /api/me, which a user without a role may ask too;
 * - `action`: the action the route needs;
 * - `method-not-allowed`: a known route asked with a method it doesn't serve (405, revealing nothing);
 * - `unmapped`: an /api route with no mapping, refused, so a route added without one is closed.
 */
export type RoutePermission =
  | { kind: 'page' }
  | { kind: 'signed-in' }
  | { kind: 'action'; action: Action }
  | { kind: 'method-not-allowed'; allow: string[] }
  | { kind: 'unmapped' };

type MethodMap = { [method: string]: RoutePermission };

const needs = (action: Action): RoutePermission => ({ kind: 'action', action });

/** Exact /api paths, by method */
export const ROUTES: { [path: string]: MethodMap } = {
  '/api/me': { GET: { kind: 'signed-in' } },
  '/api/search': { POST: needs('people:search') },
  '/api/orgs': { GET: needs('lists:read') },
  '/api/roles': { GET: needs('lists:read') },
  // The API's specification, for every role: whoever may search may read how a program does
  '/api/openapi.json': { GET: needs('people:search') },
  '/api/access': { GET: needs('access:admin') },
  // The user's tokens, or with tokens:all everyone's (decided by the route)
  '/api/tokens': { GET: needs('tokens:own'), POST: needs('tokens:own') },
  '/api/audit': { GET: needs('audit:read') }
};

/** /api paths under a prefix, by method */
export const PREFIXES: { prefix: string; methods: MethodMap }[] = [
  // One person's roles: read, replace (never leaving the service without an Admin) or remove
  { prefix: '/api/access/', methods: { GET: needs('access:admin'), PUT: needs('access:admin'), DELETE: needs('access:admin') } },
  // Revoking a token: the user's own, or with tokens:all anyone's (decided by the route)
  { prefix: '/api/tokens/', methods: { DELETE: needs('tokens:own') } }
];

export const permissionFor = (method: string, path: string): RoutePermission => {
  if (!path.startsWith('/api/')) {
    return { kind: 'page' };
  }
  const methods = ROUTES[path] ?? PREFIXES.find(({ prefix }) => path.startsWith(prefix) && path.length > prefix.length)?.methods;
  if (!methods) {
    return { kind: 'unmapped' };
  }
  const verb = (method || 'GET').toUpperCase();
  // A HEAD is a GET without the body: it needs what the GET needs
  return methods[verb] ?? (verb === 'HEAD' ? methods.GET : undefined) ?? { kind: 'method-not-allowed', allow: Object.keys(methods) };
};

/** Who is asking, their roles and what those grant */
export type Access = {
  principal: Principal;
  /** Their roles the service knows, in ROLES' order */
  roles: string[];
  actions: Action[];
  permission: RoutePermission;
  may(action: Action): boolean;
};

export type Refusal = { status: 403 | 405; body: Record<string, unknown>; headers?: Record<string, string> };

/** Where a person's roles come from (the access store) */
export type RoleSource = { getRoles(principal: string): Promise<string[]> };

export const denialMessage = (action: Action, roles: string[]): string => roles.length
  ? `None of your roles (${roles.join(', ')}) grants ${action}.`
  : 'You have no role in this service: ask an Admin of the service for one.';

export class Gate {
  constructor(private readonly roleSource: RoleSource, private readonly knownRoles: string[]) {}

  /** Decide a request from a signed-in principal (anonymous requests are answered before the gate) */
  async check(method: string, path: string, principal: Principal): Promise<{ access: Access; refusal?: Refusal }> {
    const permission = permissionFor(method, path);
    const held = principal.isAnonymous ? [] : await this.roleSource.getRoles(principal.buPrincipal!);
    const roles = this.knownRoles.filter(role => held.includes(role));
    const unknown = held.filter(role => !this.knownRoles.includes(role));
    if (unknown.length) {
      console.warn(`Ignoring roles the service doesn't know, held by ${principal.buPrincipal}: ${unknown.join(', ')}`);
    }
    const actions = actionsOf(roles);
    const access: Access = { principal, roles, actions, permission, may: action => actions.includes(action) };
    switch (permission.kind) {
      case 'page':
      case 'signed-in':
        return { access };
      case 'method-not-allowed':
        return { access, refusal: { status: 405, body: { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' }, headers: { Allow: permission.allow.join(', ') } } };
      case 'unmapped':
        return { access, refusal: { status: 403, body: { error: 'FORBIDDEN', message: `${method} ${path} is not a route of this service` } } };
      case 'action':
        return access.may(permission.action)
          ? { access }
          : { access, refusal: { status: 403, body: { error: 'FORBIDDEN', action: permission.action, roles, message: denialMessage(permission.action, roles) } } };
    }
  }
}
