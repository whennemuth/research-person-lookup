/**
 * What the UI and API handlers answer alike: JSON and HTML responses, a request's body, the search and the picklists.
 * The search body never reaches a log line.
 */
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';
import { OrgIndex, RoleIndex } from '../search/Lists';
import { SearchError } from '../search/SearchError';
import { ServiceProvider } from '../services/ServiceProvider';

export const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
export const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };

export const json = (statusCode: number, body: unknown, headers: Record<string, string> = {}): LambdaFunctionUrlResult =>
  ({ statusCode, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });

export const html = (statusCode: number, body: string): LambdaFunctionUrlResult => ({ statusCode, headers: HTML_HEADERS, body });

export const bodyOf = (event: LambdaFunctionUrlEvent): string | undefined =>
  event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;

/** A header's value, whatever case the request gave its name in */
export const headerOf = (event: LambdaFunctionUrlEvent, name: string): string | undefined =>
  Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

export const describe = (error: unknown): string => error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';

/** The search: the JSON body's parameters, answered by the search core */
export const searchResponse = async (event: LambdaFunctionUrlEvent, fullRecords: boolean): Promise<LambdaFunctionUrlResult> => {
  let body: unknown;
  try {
    body = JSON.parse(bodyOf(event) || '{}');
  } catch {
    return json(400, { error: 'INVALID_SEARCH', message: 'The search must be a JSON object of parameters' });
  }
  try {
    const service = await ServiceProvider.getSearchService();
    return json(200, await service.search(body, { fullRecords }));
  } catch (error) {
    if (error instanceof SearchError) {
      return json(error.status, error.toBody());
    }
    console.error(`Search failed: ${describe(error)}`);
    return json(500, { error: 'SEARCH_FAILED', message: 'The search failed' });
  }
};

/** A picklist: Huron's units (`orgs`) or roles, sorted by name, with an ETag, so a caller holding it gets a 304 */
export const picklistResponse = async (event: LambdaFunctionUrlEvent, list: 'orgs' | 'roles'): Promise<LambdaFunctionUrlResult> => {
  let index: OrgIndex | RoleIndex;
  try {
    const lists = ServiceProvider.getLists();
    index = list === 'orgs' ? await lists.orgs() : await lists.roles();
  } catch (error) {
    console.error(`Reading the ${list} failed: ${describe(error)}`);
    return json(503, { error: 'LISTS_UNAVAILABLE', message: `The ${list === 'orgs' ? 'units' : 'roles'} could not be read` });
  }
  const cacheHeaders = { ETag: index.etag, 'Cache-Control': 'private, no-cache' };
  const held = (headerOf(event, 'if-none-match') ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  if (held.includes(index.etag) || held.includes('*')) {
    return { statusCode: 304, headers: cacheHeaders };
  }
  const entries = [...index.entries].sort((a, b) => a.name.localeCompare(b.name) || a.hrn.localeCompare(b.hrn));
  return { statusCode: 200, headers: { 'Content-Type': 'application/json', ...cacheHeaders }, body: JSON.stringify({ [list]: entries }) };
};
