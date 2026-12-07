/**
 * The services the handlers work with, made once per Lambda instance (or local server). Patterned on pi-status's
 * src/services/ServiceProvider.ts.
 *
 * Offline (a local run: LOCAL_OFFLINE=true, never in Lambda), every store is in memory and seeded with sample data, so
 * nothing needs AWS. Who the search asks is separate (LOOKUP_SOURCES): the sample people, or with `live` a landscape's
 * real CDM and Huron. Deployed, the DynamoDB-backed stores and the real sources are used.
 *
 * So far: the search (src/search/, its sources sample or live), the org and role tables (src/lists/), the access
 * table (src/authorization/) and the page's templates. Each store joins as its phase adds it, with an interface, an
 * in-memory implementation and a DynamoDB one.
 */
import { AccessStore, DynamoDbAccessStore, InMemoryAccessStore } from '../authorization/AccessStore';
import { Gate } from '../authorization/Gate';
import { ROLES } from '../authorization/Roles';
import { ListStores, StoredListSource, dynamoDbListStores, inMemoryListStores } from '../lists/ListStores';
import { refreshLists } from '../lists/Refresh';
import { once } from '../platform/Once';
import { isRunningInLambda } from '../platform/Utils';
import { ListSource, Lists } from '../search/Lists';
import { CdmDisplayMapper } from '../search/Records';
import { SearchService } from '../search/SearchService';
import { TemplateService } from '../templates/TemplateService';
import { InMemoryCdmSource, InMemoryHuronSource, StaticListSource } from './offline/OfflineSources';
import {
  SAMPLE_CDM_RECORDS, SAMPLE_HURON_PEOPLE, SAMPLE_IDP_NAME, SAMPLE_ORGS, SAMPLE_ROLES
} from './offline/SamplePeople';
import { SAMPLE_USERS } from './offline/SampleUsers';

/** The landscape's name when none is set: a local run */
export const LOCAL_LANDSCAPE = 'local';

/** Who the search asks */
export type Sources = 'sample' | 'live';

/** How long a Lambda keeps the units and roles it read before reading the tables again (they are refreshed daily) */
export const LIST_MAX_AGE_MS = 60 * 60 * 1000;

export class ServiceProvider {
  private static accessStore?: AccessStore;
  private static gate?: Gate;
  private static templates?: TemplateService;
  private static searchService?: Promise<SearchService>;
  private static listStores?: ListStores;
  private static lists?: Lists;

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

  /**
   * Who holds which roles: offline, in memory, seeded with the sample users' roles and the local user's USER_ROLES;
   * else the access table ACCESS_TABLE names
   */
  static getAccessStore(): AccessStore {
    return this.accessStore ??= this.isOffline() ? new InMemoryAccessStore(this.offlineRoleSeed()) : DynamoDbAccessStore.fromEnvironment();
  }

  /** The gate every UI request passes, over the access store */
  static getGate(): Gate {
    return this.gate ??= new Gate(this.getAccessStore(), ROLES.map(role => role.name));
  }

  /** The page's templates: read from templates/ on each render offline, else the generated constants */
  static getTemplates(): TemplateService {
    return this.templates ??= new TemplateService(this.isOffline());
  }

  /** The org and role tables: in memory offline, else the DynamoDB tables ORGS_TABLE and ROLES_TABLE name */
  static getListStores(): ListStores {
    return this.listStores ??= this.isOffline() ? inMemoryListStores() : dynamoDbListStores();
  }

  /**
   * Huron's units and roles, as the search and the picklists use them, read from the org and role tables. Offline, the
   * in-memory tables are filled on first use by a refresh from the sample lists, or with live sources from the
   * landscape's Huron (where deployed, the refresh Lambda fills them).
   */
  static getLists(): Lists {
    if (!this.lists) {
      const stores = this.getListStores();
      const fill = this.isOffline() ? once(() => this.fillOffline(stores)) : undefined;
      this.lists = new Lists(new StoredListSource(stores, fill), this.isOffline() ? {} : { maxAgeMs: LIST_MAX_AGE_MS });
    }
    return this.lists;
  }

  private static async fillOffline(stores: ListStores): Promise<void> {
    const live = this.sources() === 'live';
    const result = await refreshLists({ source: this.refreshSource(), stores });
    console.log(`Filled the org and role tables from ${live ? `the ${this.landscape()} landscape's Huron` : 'the sample lists'}: ` +
      `${result.orgs.written} units, ${result.roles.written} roles`);
  }

  /** Where an offline refresh reads units and roles: the sample lists, or the landscape's Huron */
  private static refreshSource(): ListSource {
    if (this.sources() === 'sample') {
      this.requireOffline('The sample units and roles');
      return new StaticListSource(SAMPLE_ORGS, SAMPLE_ROLES);
    }
    const { liveListSource } = require('../search/live/LiveSearch') as typeof import('../search/live/LiveSearch');
    const landscape = this.landscape();
    return {
      orgs: async () => (await liveListSource(landscape)).orgs(),
      roles: async () => (await liveListSource(landscape)).roles()
    };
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
        lists: this.getLists(),
        cdmMapper: async () => new CdmDisplayMapper({ currentTerms: [], idpName: SAMPLE_IDP_NAME })
      });
    }
    // Loaded only for live sources: it brings in the config chain and the AWS SDK
    const { liveSearchService } = require('../search/live/LiveSearch') as typeof import('../search/live/LiveSearch');
    return liveSearchService(this.landscape(), this.getLists());
  }

  /** Forget every service made, so the next call makes it again from the environment (tests) */
  static reset(): void {
    this.accessStore = undefined;
    this.gate = undefined;
    this.templates = undefined;
    this.searchService = undefined;
    this.listStores = undefined;
    this.lists = undefined;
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
