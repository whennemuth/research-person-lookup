/**
 * The refresh of the org and role tables: read Huron's units and roles whole, write every one with this refresh's
 * time, then delete what this refresh didn't see. Deployed, the refresh Lambda runs it daily (Phase 7); a local run
 * fills its in-memory tables with it on first use, from the sample lists or a landscape's Huron.
 *
 * A harness (LOOKUP_REFRESH) runs one refresh and prints counts:
 *
 *   npx tsx src/lists/Refresh.ts
 *
 * with, in .env (see example-env.md):
 *   LOOKUP_REFRESH_SOURCES      sample (default) or live (a landscape's Huron, read-only)
 *   LOOKUP_REFRESH_LANDSCAPE    the landscape live sources read
 *   LOOKUP_REFRESH_TARGET       memory (default: nothing kept) or dynamodb (the tables ORGS_TABLE and ROLES_TABLE name)
 *   LOOKUP_REFRESH_ORGS_TABLE, LOOKUP_REFRESH_ROLES_TABLE, LOOKUP_REFRESH_REGION   for the dynamodb target
 *   INTEGRATION_CONFIG_PATH, INTEGRATION_SECRET_NAME, INTEGRATION_SECRET_REGION, and Huron's credential variables: see
 *   src/search/live/LiveConfig.ts
 */
import { ListSource } from '../search/Lists';
import { ListStore, ListStores } from './ListStores';

export type RefreshCounts = {
  /** Entries the source gave */
  read: number;
  /** Entries written (a repeated key is written once) */
  written: number;
  /** Entries the table held that this refresh didn't see, now deleted */
  deleted: number;
  /** Entries that repeated an earlier one's key, left out */
  duplicates: number;
};

export type RefreshResult = { refreshedAt: string; orgs: RefreshCounts; roles: RefreshCounts };

export type RefreshParams = {
  source: ListSource;
  stores: ListStores;
  now?: () => Date;
  /**
   * The largest share of a table one refresh may delete (default 0.5). A source that answers short (a page missing, a
   * filter changed) would otherwise empty the picklists; a real reorganization this large is applied by hand.
   */
  maxDeleteShare?: number;
};

export const DEFAULT_MAX_DELETE_SHARE = 0.5;

/** Refresh both tables. Both lists are read before either table is written, so a failed read changes nothing. */
export const refreshLists = async (params: RefreshParams): Promise<RefreshResult> => {
  const { source, stores, now = () => new Date(), maxDeleteShare = DEFAULT_MAX_DELETE_SHARE } = params;
  const [orgs, roles] = await Promise.all([source.orgs(), source.roles()]);
  const refreshedAt = now().toISOString();
  return {
    refreshedAt,
    orgs: await replace(stores.orgs, orgs, refreshedAt, 'units', maxDeleteShare),
    roles: await replace(stores.roles, roles, refreshedAt, 'roles', maxDeleteShare)
  };
};

const replace = async <T extends object>(
  store: ListStore<T & { refreshedAt: string }>, entries: T[], refreshedAt: string, what: string, maxDeleteShare: number
): Promise<RefreshCounts> => {
  if (!entries.length) {
    throw new Error(`The source gave no ${what}: the ${what} table is left as it was`);
  }
  const keyField = store.keyField as keyof T;
  const unique = new Map<string, T & { refreshedAt: string }>();
  for (const entry of entries) {
    const key = String(entry[keyField]);
    if (!unique.has(key)) {
      unique.set(key, { ...entry, refreshedAt });
    }
  }
  const held = (await store.all()).map(entry => String(entry[store.keyField]));
  const stale = held.filter(key => !unique.has(key));
  if (stale.length > held.length * maxDeleteShare) {
    throw new Error(`The source gave ${unique.size} ${what} and the table holds ${held.length}: deleting ${stale.length} ` +
      `would pass the ${Math.round(maxDeleteShare * 100)}% a refresh may delete, so the ${what} table is left as it was`);
  }
  await store.putAll([...unique.values()]);
  await store.deleteKeys(stale);
  return { read: entries.length, written: unique.size, deleted: stale.length, duplicates: entries.length - unique.size };
};

if (require.main === module) {
  (async () => {
    require('dotenv').config({ quiet: true });
    const { TestEnvironment } = require('integration-core') as typeof import('integration-core');
    const testEnvironment = TestEnvironment('LOOKUP_REFRESH');
    [
      'SOURCES',
      'LANDSCAPE',
      'TARGET',
      'ORGS_TABLE',
      'ROLES_TABLE',
      'REGION',
      'INTEGRATION_CONFIG_PATH',
      'INTEGRATION_SECRET_NAME',
      'INTEGRATION_SECRET_REGION'
    ].forEach(testEnvironment.getVarOrEmptyString);

    const { SOURCES = 'sample', LANDSCAPE = '', TARGET = 'memory', REGION } = process.env;
    let source: ListSource;
    if (SOURCES === 'live') {
      if (!LANDSCAPE) {
        throw new Error('LOOKUP_REFRESH_SOURCES=live needs LOOKUP_REFRESH_LANDSCAPE');
      }
      const { liveListSource } = require('../search/live/LiveSearch') as typeof import('../search/live/LiveSearch');
      source = await liveListSource(LANDSCAPE);
    } else {
      const { StaticListSource } = require('../services/offline/OfflineSources') as typeof import('../services/offline/OfflineSources');
      const { SAMPLE_ORGS, SAMPLE_ROLES } = require('../services/offline/SamplePeople') as typeof import('../services/offline/SamplePeople');
      source = new StaticListSource(SAMPLE_ORGS, SAMPLE_ROLES);
    }
    const { dynamoDbListStores, inMemoryListStores } = require('./ListStores') as typeof import('./ListStores');
    const stores = TARGET === 'dynamodb' ? dynamoDbListStores(undefined, REGION || undefined) : inMemoryListStores();

    const started = Date.now();
    const result = await refreshLists({ source, stores });
    const orgs = await stores.orgs.all();
    const hrns = new Set(orgs.map(org => org.hrn));
    console.log(JSON.stringify({
      ms: Date.now() - started,
      target: TARGET,
      ...result,
      units: {
        top: orgs.filter(org => !org.parentHrn).length,
        withParent: orgs.filter(org => org.parentHrn).length,
        parentUnknown: orgs.filter(org => org.parentHrn && !hrns.has(org.parentHrn)).length,
        inactive: orgs.filter(org => org.active === false).length
      }
    }, null, 2));
  })().catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
    process.exit(1);
  });
}
