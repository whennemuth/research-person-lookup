/**
 * The search over a landscape's real CDM and Huron (read-only). src/api/v1/PeopleSearchHarness.ts runs one search
 * against them.
 */
import { BuCdmCurrentTermsDataSource, Config, Term } from 'integration-huron-person';
import { once } from '../../platform/Once';
import { within } from '../../platform/TimeLimit';
import { Lists } from '../Lists';
import { CdmDisplayMapper } from '../Records';
import { SearchService } from '../SearchService';
import { HuronClient } from './HuronClient';
import { loadLiveConfig } from './LiveConfig';
import { HuronListSource, LiveCdmSource, LiveHuronSource, liveEndpoints } from './LiveSources';

type Connection = { config: Config; endpoints: ReturnType<typeof liveEndpoints>; huron: HuronClient };

const connections = new Map<string, () => Promise<Connection>>();

/**
 * A landscape's config and Huron client, made once (and again after a failure), so the search and the org and role
 * refresh share one config read and one JWT. `credentials` (the service's own, laid over the landscape's) are the same
 * for every call in a process: the first call's are kept.
 */
const connect = (landscape: string, credentials?: Partial<Config>): Promise<Connection> => {
  if (!connections.has(landscape)) {
    connections.set(landscape, once(async () => {
      const config = await loadLiveConfig(landscape, credentials);
      const endpoints = liveEndpoints(config);
      return { config, endpoints, huron: new HuronClient(endpoints.huron) };
    }));
  }
  return connections.get(landscape)!();
};

/** Huron's units and roles, read from a landscape's Huron (the refresh's source) */
export const liveListSource = async (landscape: string, credentials?: Partial<Config>): Promise<HuronListSource> =>
  new HuronListSource((await connect(landscape, credentials)).huron);

/**
 * The search over a landscape's CDM and Huron. Its units and roles come from `lists` (the org and role tables), or
 * when not given, from that Huron directly, read whole on first use (the harness).
 *
 * `timeMs` limits each search, and so each request to CDM: a landscape's config may allow CDM minutes, for the sync's
 * sake, longer than a Lambda has.
 */
export const liveSearchService = async (
  landscape: string, timeMs: number, lists?: Lists, credentials?: Partial<Config>
): Promise<SearchService> => {
  const { config, endpoints, huron } = await connect(landscape, credentials);
  const { endpoint, fetchPath } = endpoints.cdm;
  return new SearchService({
    cdm: new LiveCdmSource({ ...endpoint, timeout: Math.min(endpoint.timeout ?? timeMs, timeMs) }, fetchPath),
    huron: new LiveHuronSource(huron),
    lists: lists ?? new Lists(new HuronListSource(huron)),
    // The current terms (DataMapper places students with them), read when a CDM record is first displayed. Limited here
    // too, so that later searches ask again rather than wait for a reading that hangs
    cdmMapper: once(async () => {
      const currentTerms: Term[] = await within(timeMs, () => new BuCdmCurrentTermsDataSource({ config }).fetchRaw());
      return new CdmDisplayMapper({ currentTerms, idpName: endpoints.idpName, idpDomain: endpoints.idpDomain });
    }),
    limits: { timeMs }
  });
};
