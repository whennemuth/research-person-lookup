/**
 * The services the handlers work with, made once per Lambda instance (or local server). Patterned on pi-status's
 * src/services/ServiceProvider.ts.
 *
 * Offline (a local run: LOCAL_OFFLINE=true, never in Lambda), every store is in memory and seeded with sample data, so
 * nothing needs AWS. Who the search asks is separate (LOOKUP_SOURCES): the sample people, or with `live` a landscape's
 * real CDM and Huron. Deployed, the DynamoDB-backed stores and the real sources are used.
 *
 * So far: the search (src/search/, its sources sample or live) and the role lookup (offline only). Each store joins as
 * its phase adds it, with an interface, an in-memory implementation and a DynamoDB one.
 */
import { isRunningInLambda } from '../platform/Utils';
import { Lists } from '../search/Lists';
import { CdmDisplayMapper } from '../search/Records';
import { SearchService } from '../search/SearchService';
import { InMemoryCdmSource, InMemoryHuronSource, StaticListSource } from './offline/OfflineSources';
import {
  SAMPLE_CDM_RECORDS, SAMPLE_HURON_PEOPLE, SAMPLE_IDP_NAME, SAMPLE_ORGS, SAMPLE_ROLES
} from './offline/SamplePeople';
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
  private static searchService?: Promise<SearchService>;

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

  /**
   * The search: over the sample people (offline only), or a landscape's real CDM and Huron. Made once; a failure to
   * make it (the config secret unreadable, say) is tried again on the next call.
   */
  static getSearchService(): Promise<SearchService> {
    return this.searchService ??= this.makeSearchService().catch(error => {
      this.searchService = undefined;
      throw error;
    });
  }

  private static async makeSearchService(): Promise<SearchService> {
    if (this.sources() === 'sample') {
      this.requireOffline('The sample people');
      return new SearchService({
        cdm: new InMemoryCdmSource(SAMPLE_CDM_RECORDS),
        huron: new InMemoryHuronSource(SAMPLE_HURON_PEOPLE),
        lists: new Lists(new StaticListSource(SAMPLE_ORGS, SAMPLE_ROLES)),
        cdmMapper: async () => new CdmDisplayMapper({ currentTerms: [], idpName: SAMPLE_IDP_NAME })
      });
    }
    // Loaded only for live sources: it brings in the config chain and the AWS SDK
    const { liveSearchService } = require('../search/live/LiveSearch') as typeof import('../search/live/LiveSearch');
    return liveSearchService(this.landscape());
  }

  /** Forget every service made, so the next call makes it again from the environment (tests) */
  static reset(): void {
    this.roleLookup = undefined;
    this.searchService = undefined;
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
