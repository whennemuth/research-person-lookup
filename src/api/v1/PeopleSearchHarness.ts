/**
 * A harness (LOOKUP_SEARCH) that runs one search, as version 1 of the API takes and answers it, against the sample
 * people or a landscape's real CDM and Huron (read-only):
 *
 *   npx tsx src/api/v1/PeopleSearchHarness.ts
 *
 * with, in .env (see example-env.md):
 *   LOOKUP_SEARCH_SOURCES       sample (default) or live
 *   LOOKUP_SEARCH_LANDSCAPE     the landscape live sources ask (its integration config secret:
 *                               see src/search/live/LiveConfig.ts)
 *   LOOKUP_SEARCH_REQUEST       the search, as the JSON body the routes take, e.g. {"lastName":"Smith","personType":"student"}
 *   LOOKUP_SEARCH_FULL_RECORDS  true: as a caller allowed full records
 *   LOOKUP_SEARCH_PAGES         how many pages to follow (default 1)
 *   LOOKUP_SEARCH_SHOW_PEOPLE   true: print the people found; otherwise only counts are printed
 *                              (live sources also log their requests, which name what was searched for)
 *   INTEGRATION_CONFIG_PATH, INTEGRATION_SECRET_NAME, INTEGRATION_SECRET_REGION, and the DATATARGET_/DATASOURCE_
 *   credential variables: see src/search/live/LiveConfig.ts
 */
import { SearchService } from '../../search/SearchService';
import { searchPeople } from './PeopleSearch';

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
      const { liveSearchService } = require('../../search/live/LiveSearch') as typeof import('../../search/live/LiveSearch');
      // Longer than a Lambda allows: here a search by unit or role first reads Huron's whole lists
      service = await liveSearchService(LANDSCAPE, 120_000);
    } else {
      process.env.LOCAL_OFFLINE = 'true';
      process.env.LOOKUP_SOURCES = 'sample';
      const { ServiceProvider } = require('../../services/ServiceProvider') as typeof import('../../services/ServiceProvider');
      service = await ServiceProvider.getSearchService();
    }

    let body = JSON.parse(REQUEST);
    for (let page = 1; page <= Math.max(1, Number(PAGES) || 1); page++) {
      const started = Date.now();
      const result = await searchPeople(service, body, { fullRecords: FULL_RECORDS === 'true' });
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
