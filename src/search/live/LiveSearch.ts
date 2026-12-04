/**
 * The search over a landscape's real CDM and Huron (read-only), and a harness (LOOKUP_SEARCH) that runs one search
 * against them, or against the sample people:
 *
 *   npx tsx src/search/live/LiveSearch.ts
 *
 * with, in .env (see example-env.md):
 *   LOOKUP_SEARCH_SOURCES       sample (default) or live
 *   LOOKUP_SEARCH_LANDSCAPE     the landscape live sources ask (its integration config secret; see LiveConfig.ts)
 *   LOOKUP_SEARCH_REQUEST       the search, as the JSON body the routes take, e.g. {"lastName":"Smith","personType":"student"}
 *   LOOKUP_SEARCH_FULL_RECORDS  true: as a caller allowed full records
 *   LOOKUP_SEARCH_PAGES         how many pages to follow (default 1)
 *   LOOKUP_SEARCH_SHOW_PEOPLE   true: print the people found; otherwise only counts are printed
 *   INTEGRATION_CONFIG_PATH, INTEGRATION_SECRET_NAME, INTEGRATION_SECRET_REGION, and the DATATARGET_/DATASOURCE_
 *   credential variables: see LiveConfig.ts
 */
import { BuCdmCurrentTermsDataSource, Term } from 'integration-huron-person';
import { Lists } from '../Lists';
import { CdmDisplayMapper } from '../Records';
import { SearchService } from '../SearchService';
import { HuronClient } from './HuronClient';
import { loadLiveConfig } from './LiveConfig';
import { HuronListSource, LiveCdmSource, LiveHuronSource, liveEndpoints } from './LiveSources';

/** A function that makes its value once, and again after a failure */
export const once = <T>(make: () => Promise<T>): (() => Promise<T>) => {
  let made: Promise<T> | undefined;
  return () => made ??= make().catch(error => {
    made = undefined;
    throw error;
  });
};

export const liveSearchService = async (landscape: string): Promise<SearchService> => {
  const config = await loadLiveConfig(landscape);
  const endpoints = liveEndpoints(config);
  const client = new HuronClient(endpoints.huron);
  return new SearchService({
    cdm: new LiveCdmSource(endpoints.cdm.endpoint, endpoints.cdm.fetchPath),
    huron: new LiveHuronSource(client),
    lists: new Lists(new HuronListSource(client)),
    // The current terms (DataMapper places students with them), read when a CDM record is first displayed
    cdmMapper: once(async () => {
      const currentTerms: Term[] = await new BuCdmCurrentTermsDataSource({ config }).fetchRaw();
      return new CdmDisplayMapper({ currentTerms, idpName: endpoints.idpName, idpDomain: endpoints.idpDomain });
    })
  });
};

if (require.main === module) {
  (async () => {
    require('dotenv').config({ quiet: true });
    const { TestEnvironment } = require('integration-core') as typeof import('integration-core');
    const testEnvironment = TestEnvironment('LOOKUP_SEARCH');
    [
      'SOURCES',
      'LANDSCAPE',
      'REQUEST',
      'FULL_RECORDS',
      'PAGES',
      'SHOW_PEOPLE',
      'INTEGRATION_CONFIG_PATH',
      'INTEGRATION_SECRET_NAME',
      'INTEGRATION_SECRET_REGION'
    ].forEach(testEnvironment.getVarOrEmptyString);

    const { SOURCES = 'sample', LANDSCAPE = '', REQUEST = '', FULL_RECORDS, PAGES = '1', SHOW_PEOPLE } = process.env;
    if (!REQUEST) {
      throw new Error('Set LOOKUP_SEARCH_REQUEST to the search, e.g. {"lastName":"Smith"}');
    }
    let service: SearchService;
    if (SOURCES === 'live') {
      if (!LANDSCAPE) {
        throw new Error('LOOKUP_SEARCH_SOURCES=live needs LOOKUP_SEARCH_LANDSCAPE');
      }
      service = await liveSearchService(LANDSCAPE);
    } else {
      process.env.LOCAL_OFFLINE = 'true';
      process.env.LOOKUP_SOURCES = 'sample';
      const { ServiceProvider } = require('../../services/ServiceProvider') as typeof import('../../services/ServiceProvider');
      service = await ServiceProvider.getSearchService();
    }

    let body = JSON.parse(REQUEST);
    for (let page = 1; page <= Math.max(1, Number(PAGES) || 1); page++) {
      const started = Date.now();
      const result = await service.search(body, { fullRecords: FULL_RECORDS === 'true' });
      const elapsed = Date.now() - started;
      if ('display' in result) {
        console.log(JSON.stringify({ page, ms: elapsed, found: 'one person', source: result.source, fullRecord: Boolean(result.person) }));
      } else {
        console.log(JSON.stringify({ page, ms: elapsed, people: result.people.length, total: result.total, truncated: result.truncated, more: Boolean(result.cursor) }));
      }
      if (SHOW_PEOPLE === 'true') {
        console.log(JSON.stringify(result, null, 2));
      }
      if (!('cursor' in result) || !result.cursor) {
        break;
      }
      body = { ...body, cursor: result.cursor };
    }
  })().catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
    process.exit(1);
  });
}
