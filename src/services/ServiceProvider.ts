/**
 * The services the handlers work with, made once per Lambda instance (or local server). Patterned on pi-status's
 * src/services/ServiceProvider.ts.
 *
 * Offline (a local run: LOCAL_OFFLINE=true, never in Lambda), every store is in memory and seeded with sample data, so
 * nothing needs AWS. Who the search asks is separate (LOOKUP_SOURCES): the sample people, or with `live` a landscape's
 * real CDM and Huron. Deployed, the DynamoDB-backed stores and the real sources are used.
 *
 * So far only the role lookup exists, offline only; each store and source joins as its phase adds it, with an
 * interface, an in-memory implementation and a DynamoDB one.
 */
import { isRunningInLambda } from '../platform/Utils';
import { SAMPLE_USERS } from './offline/SampleUsers';

/** The landscape's name when none is set: a local run */
export const LOCAL_LANDSCAPE = 'local';

/** Who the search asks */
export type Sources = 'sample' | 'live';

/** Who holds which of the service's roles. Replaced by the role assignment store when the access table arrives */
export interface RoleLookup {
  rolesOf(buPrincipal: string): Promise<string[]>;
}

export class InMemoryRoleLookup implements RoleLookup {
  constructor(private readonly assignments: { [buPrincipal: string]: string[] }) {}

  async rolesOf(buPrincipal: string): Promise<string[]> {
    return [...(this.assignments[buPrincipal.trim().toLowerCase()] ?? [])];
  }
}

export class ServiceProvider {
  private static roleLookup?: RoleLookup;

  /** A local run on in-memory stores (never true in Lambda) */
  static isOffline(): boolean {
    return !isRunningInLambda() && process.env.LOCAL_OFFLINE === 'true';
  }

  /** Who the search asks: the sample people only offline, and only when not told `live` */
  static sources(): Sources {
    if (!this.isOffline()) {
      return 'live';
    }
    return process.env.LOOKUP_SOURCES === 'live' ? 'live' : 'sample';
  }

  static landscape(): string {
    return process.env.LANDSCAPE || LOCAL_LANDSCAPE;
  }

  /** Who holds which roles: offline, the sample users' roles, and the local user's USER_ROLES */
  static getRoleLookup(): RoleLookup {
    this.requireOffline('The role assignments');
    return this.roleLookup ??= new InMemoryRoleLookup(this.offlineRoleSeed());
  }

  /** Forget every service made, so the next call makes it again from the environment (tests) */
  static reset(): void {
    this.roleLookup = undefined;
  }

  /** Sample data must never be served by a deployed app */
  static requireOffline(what: string): void {
    if (!this.isOffline()) {
      throw new Error(`${what} has only an offline implementation so far: run locally with LOCAL_OFFLINE=true`);
    }
  }

  /**
   * Offline, every sample user holds their sample roles, and the local user (USER_PRINCIPAL) holds USER_ROLES instead
   * when it is set (comma-delimited; "none" for no role).
   */
  private static offlineRoleSeed(): { [buPrincipal: string]: string[] } {
    const seed: { [buPrincipal: string]: string[] } = Object.fromEntries(
      SAMPLE_USERS.filter(user => user.roles.length).map(user => [user.buPrincipal, user.roles])
    );
    const user = process.env.USER_PRINCIPAL?.trim().toLowerCase();
    if (user && process.env.USER_ROLES !== undefined) {
      const roles = process.env.USER_ROLES.split(',').map(role => role.trim()).filter(role => role && role !== 'none');
      if (roles.length) {
        seed[user] = roles;
      } else {
        delete seed[user];
      }
    }
    return seed;
  }
}
