/**
 * The administration tab's routes, behind the gate's access:admin. Adapted from the fargate dashboard's AccessRoutes.ts
 * (integration-huron-person-fargate/dashboard/src/handlers/), without its bulk grant and profiles:
 * - `GET /api/access`: everyone with a role, and the roles there are;
 * - `GET /api/access/{person}`: one person's roles (a buPrincipal or <id>@bu.edu);
 * - `PUT /api/access/{person}` `{ roles }`: replace their roles, less any role another of them covers, answering what
 *   was dropped as `pruned`;
 * - `DELETE /api/access/{person}`: remove them all.
 * A change that would leave the service without an Admin is refused 409 LAST_ADMIN. Refusals are `{ error, message }`.
 */
import { AccessStore } from '../authorization/AccessStore';
import { ADMIN_ROLE, ROLES, pruneCoveredRoles, roleNamed } from '../authorization/Roles';
import { PrincipalResolver } from '../platform/authorization/Principal';

export type AccessResponse = { status: number; body: Record<string, unknown> };

const PERSON_PATH = /^\/api\/access\/([^/]+)$/;

const refuse = (status: number, error: string, message: string): AccessResponse => ({ status, body: { error, message } });

/** The roles there are, for the tab's checkboxes */
export const roleCatalog = () => ROLES.map(role => ({ name: role.name, description: role.description, actions: [...role.actions] }));

export class AccessRoutes {
  constructor(private readonly store: AccessStore) {}

  async answer(request: { method: string; path: string; body?: string; assignedBy: string }): Promise<AccessResponse> {
    const { method, path, body, assignedBy } = request;
    if (path === '/api/access') {
      return { status: 200, body: { assignments: await this.store.list(), roles: roleCatalog() } };
    }
    const person = path.match(PERSON_PATH)?.[1];
    if (person === undefined) {
      return refuse(404, 'NOT_FOUND', `No route ${method} ${path}`);
    }
    let input: string;
    try {
      input = decodeURIComponent(person);
    } catch {
      return refuse(400, 'INVALID_PRINCIPAL', 'Not a buPrincipal or eduPersonPrincipalName');
    }
    const resolution = PrincipalResolver.resolve(input);
    if (!resolution.ok) {
      return refuse(400, 'INVALID_PRINCIPAL', resolution.reason);
    }
    const principal = resolution.buPrincipal;
    switch (method.toUpperCase()) {
      case 'GET': {
        const assignment = await this.store.getAssignment(principal);
        return { status: 200, body: assignment ?? { principal, roles: [] } };
      }
      case 'PUT': {
        let parsed: any;
        try {
          parsed = JSON.parse(body || '');
        } catch {
          return refuse(400, 'INVALID_REQUEST', 'The request body must be JSON: { "roles": [...] }');
        }
        const roles = parsed?.roles;
        if (!Array.isArray(roles) || roles.some(role => typeof role !== 'string')) {
          return refuse(400, 'INVALID_REQUEST', 'roles must be a list of role names (empty to remove them all)');
        }
        const unknown = roles.filter(role => !roleNamed(role));
        if (unknown.length) {
          return refuse(400, 'INVALID_ROLE', `Unknown role(s): ${unknown.join(', ')} (known: ${ROLES.map(role => role.name).join(', ')})`);
        }
        return this.setRoles(principal, roles, assignedBy);
      }
      case 'DELETE':
        return this.setRoles(principal, [], assignedBy);
      default:
        return refuse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }
  }

  /**
   * Replace a person's roles, less the covered ones, unless that leaves no Admin (judged on the roles that would be
   * saved, against the store as it is now: two Admins removing each other at the same moment could both pass, which the
   * Admin-seeding harness puts right).
   */
  private async setRoles(principal: string, chosen: string[], assignedBy: string): Promise<AccessResponse> {
    const { kept: roles, pruned } = pruneCoveredRoles(chosen);
    const current = await this.store.getRoles(principal);
    if (current.includes(ADMIN_ROLE) && !roles.includes(ADMIN_ROLE)) {
      const admins = await this.store.holdersOf(ADMIN_ROLE);
      if (admins.every(admin => admin === principal)) {
        return refuse(409, 'LAST_ADMIN', `${principal} is the service's last Admin: give someone else Admin first, so the service always has one.`);
      }
    }
    const change = await this.store.setRoles(principal, roles, assignedBy);
    return { status: 200, body: { principal, ...change, pruned } };
  }
}
