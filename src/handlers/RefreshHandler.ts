/**
 * The refresh Lambda's handler: rewrites the org and role tables from the landscape's Huron (src/lists/Refresh.ts).
 * Run daily by its EventBridge rule, and once after the stack is first created so the picklists aren't empty until
 * the next morning. A failure is thrown, so the invocation fails and its log says why (never a unit's or role's
 * values: Huron's units and roles are no person data, but the counts are all that's needed).
 */
import { refreshLists, RefreshResult } from '../lists/Refresh';
import { ServiceProvider } from '../services/ServiceProvider';
import { liveListSource } from '../search/live/LiveSearch';

export const handler = async (): Promise<RefreshResult> => {
  await ServiceProvider.load();
  const landscape = ServiceProvider.landscape();
  const source = await liveListSource(landscape, ServiceProvider.credentials());
  const result = await refreshLists({ source, stores: ServiceProvider.getListStores() });
  console.log(`Refreshed the org and role tables from the ${landscape} landscape's Huron: ${JSON.stringify(result)}`);
  return result;
};
