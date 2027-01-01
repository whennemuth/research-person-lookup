/**
 * The services the handlers work with, made once per Lambda instance (or local server). Patterned on pi-status's
 * src/services/ServiceProvider.ts.
 *
 * Offline (a local run: LOCAL_OFFLINE=true, never in Lambda), every store is in memory and seeded with sample data, so
 * nothing needs AWS. Who the search asks is separate (LOOKUP_SOURCES): the sample people, or with `live` a landscape's
 * real CDM and Huron. Deployed, the DynamoDB-backed stores and the real sources are used.
 *
 * So far: the search (src/search/, its sources sample or live), the org and role tables (src/lists/), the access
 * table (src/authorization/), the API tokens and rate counts (src/api/), the audit (src/audit/) and the page's
 * templates. Each store joins as its phase adds it, with an interface, an
 * in-memory implementation and a DynamoDB one.
 *
 * Deployed, the keys (the API's signing key, the audit's HMAC key) and the service's own credentials come from the
 * service's secret (src/services/ServiceSecret.ts), read once per instance by load(), which each handler awaits before
 * it uses a service. Locally, they come from the environment or are made at start-up.
 */
import { randomBytes } from 'crypto';
import { ApiSigningKey, generateSigningKey, signingKeyFromPem } from '../api/ApiJwt';
import { DynamoDbTokenStore, InMemoryTokenStore, TokenStore } from '../api/ApiTokens';
import { ApiSettings, DEFAULT_JWT_LIFETIME_MINUTES } from '../api/Exchange';
import { DynamoDbRateStore, InMemoryRateStore, RateStore, requestsPerMinute } from '../api/RateLimit';
import { AuditMasker } from '../audit/Audit';
import { AuditStore, DynamoDbAuditStore, InMemoryAuditStore } from '../audit/AuditStore';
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
import { ServiceSecretValues, serviceSecretFromEnvironment } from './ServiceSecret';

/** The landscape's name when none is set: a local run */
export const LOCAL_LANDSCAPE = 'local';

/** Who the search asks */
export type Sources = 'sample' | 'live';

/** The API's URL: deployed, the page's host, as the stack sets it for both web Lambdas; locally, the local server's */
export const API_URL = 'API_URL';
/** The JWTs' signing key: PEM, and its id (locally; deployed, the service's secret's apiJwtPrivateKey and apiJwtKid) */
export const API_JWT_PRIVATE_KEY = 'API_JWT_PRIVATE_KEY';
export const API_JWT_KID = 'API_JWT_KID';
/** The JWTs' lifetime in minutes, which the stack sets from the context's API_AUTH.jwtLifetimeMinutes */
export const API_JWT_LIFETIME_MINUTES = 'API_JWT_LIFETIME_MINUTES';

/** The audit's HMAC key, which masks identifying search values (locally; deployed, the service's secret's auditHmacKey) */
export const AUDIT_HMAC_KEY = 'AUDIT_HMAC_KEY';

/**
 * How long a search may take, in seconds. The stack sets it to a little less than each web Lambda may take, so that a
 * search whose source doesn't answer still ends with an answer and an audit entry
 */
export const SEARCH_TIME_LIMIT_SECONDS = 'SEARCH_TIME_LIMIT_SECONDS';
export const DEFAULT_SEARCH_TIME_LIMIT_SECONDS = 25;

/** How long a Lambda keeps the units and roles it read before reading the tables again (they are refreshed daily) */
export const LIST_MAX_AGE_MS = 60 * 60 * 1000;

export class ServiceProvider {
  private static accessStore?: AccessStore;
  private static gate?: Gate;
  private static templates?: TemplateService;
  private static tokenStore?: TokenStore;
  private static rateStore?: RateStore;
  private static signingKey?: ApiSigningKey;
  private static auditStore?: AuditStore;
  private static auditMasker?: AuditMasker;
  private static searchService?: Promise<SearchService>;
  private static listStores?: ListStores;
  private static lists?: Lists;
  private static secret?: ServiceSecretValues;
  private static loading?: Promise<void>;

  /**
   * Read the service's secret, once per instance (and again after a failure): nothing to read locally, where no
   * secret is named. Every handler awaits it before it uses a service.
   */
  static load(read: () => Promise<ServiceSecretValues> = () => serviceSecretFromEnvironment()): Promise<void> {
    return this.loading ??= read().then(values => {
      this.secret = values;
    }).catch(error => {
      this.loading = undefined;
      throw error;
    });
  }

  /** The service's secret's values, once load() has read them; none locally */
  private static secretValues(): ServiceSecretValues {
    if (!this.secret && !this.isOffline()) {
      throw new Error('The service secret has not been read: await ServiceProvider.load() first');
    }
    return this.secret ?? {};
  }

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

  /** The API tokens: in memory offline, else the table TOKENS_TABLE names */
  static getTokenStore(): TokenStore {
    return this.tokenStore ??= this.isOffline() ? new InMemoryTokenStore() : DynamoDbTokenStore.fromEnvironment();
  }

  /** The API's request counts: in memory offline, else the table RATE_TABLE names */
  static getRateStore(): RateStore {
    return this.rateStore ??= this.isOffline() ? new InMemoryRateStore() : DynamoDbRateStore.fromEnvironment();
  }

  /** The API's URL: API_URL, or offline the local server's */
  static apiUrl(): string {
    const url = process.env[API_URL] || (this.isOffline() ? `http://localhost:${process.env.PORT || 3000}` : undefined);
    if (!url) {
      throw new Error(`The API's URL is ${API_URL}, which is not set`);
    }
    return url.replace(/\/$/, '');
  }

  /**
   * What the API signs and checks its JWTs with. Offline without API_JWT_PRIVATE_KEY, a key pair made at start-up
   * (JWTs from before a restart are then refused, as the tokens are forgotten anyway).
   */
  static getApiSettings(): ApiSettings {
    if (!this.signingKey) {
      const secret = this.secretValues();
      const pem = secret.apiJwtPrivateKey || process.env[API_JWT_PRIVATE_KEY];
      if (pem) {
        // A PEM set in one line of an environment file has its line breaks written as \n
        this.signingKey = signingKeyFromPem(secret.apiJwtKid || process.env[API_JWT_KID] || 'api-1', pem.replace(/\\n/g, '\n'));
      } else {
        this.requireOffline('A signing key made at start-up');
        this.signingKey = generateSigningKey('local');
      }
    }
    const lifetime = Number(process.env[API_JWT_LIFETIME_MINUTES]);
    return {
      url: this.apiUrl(),
      jwtLifetimeMinutes: Number.isFinite(lifetime) && lifetime > 0 ? lifetime : DEFAULT_JWT_LIFETIME_MINUTES,
      key: this.signingKey,
      requestsPerMinute: requestsPerMinute()
    };
  }

  /** The audit trail: in memory offline, else the table AUDIT_TABLE names */
  static getAuditStore(): AuditStore {
    return this.auditStore ??= this.isOffline() ? new InMemoryAuditStore() : DynamoDbAuditStore.fromEnvironment();
  }

  /**
   * What masks a search's identifying values in the audit: keyed by AUDIT_HMAC_KEY, or offline without it a key made
   * at start-up (masks then differ from run to run, as the in-memory trail is forgotten anyway)
   */
  static getAuditMasker(): AuditMasker {
    if (!this.auditMasker) {
      const key = this.secretValues().auditHmacKey || process.env[AUDIT_HMAC_KEY];
      if (!key) {
        this.requireOffline('An audit key made at start-up');
      }
      this.auditMasker = new AuditMasker(key || randomBytes(32).toString('base64url'));
    }
    return this.auditMasker;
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
      orgs: async () => (await liveListSource(landscape, this.credentials())).orgs(),
      roles: async () => (await liveListSource(landscape, this.credentials())).roles()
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

  private static searchTimeMs(): number {
    const seconds = Number(process.env[SEARCH_TIME_LIMIT_SECONDS]);
    return (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_SEARCH_TIME_LIMIT_SECONDS) * 1000;
  }

  private static async makeSearchService(): Promise<SearchService> {
    const timeMs = this.searchTimeMs();
    if (this.sources() === 'sample') {
      this.requireOffline('The sample people');
      return new SearchService({
        cdm: new InMemoryCdmSource(SAMPLE_CDM_RECORDS),
        huron: new InMemoryHuronSource(SAMPLE_HURON_PEOPLE),
        lists: this.getLists(),
        cdmMapper: async () => new CdmDisplayMapper({ currentTerms: [], idpName: SAMPLE_IDP_NAME }),
        limits: { timeMs }
      });
    }
    // Loaded only for live sources: it brings in the config chain and the AWS SDK
    const { liveSearchService } = require('../search/live/LiveSearch') as typeof import('../search/live/LiveSearch');
    return liveSearchService(this.landscape(), timeMs, this.getLists(), this.credentials());
  }

  /** The service's own credentials, laid over the landscape's integration config (none locally: the environment's) */
  static credentials(): ServiceSecretValues['huronPersonConfig'] {
    return this.secretValues().huronPersonConfig;
  }

  /** Forget every service made, so the next call makes it again from the environment (tests) */
  static reset(): void {
    this.accessStore = undefined;
    this.gate = undefined;
    this.templates = undefined;
    this.tokenStore = undefined;
    this.rateStore = undefined;
    this.signingKey = undefined;
    this.auditStore = undefined;
    this.auditMasker = undefined;
    this.searchService = undefined;
    this.listStores = undefined;
    this.lists = undefined;
    this.secret = undefined;
    this.loading = undefined;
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
