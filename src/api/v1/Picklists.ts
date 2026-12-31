/**
 * Version 1's picklists: Huron's units and roles, to search by. Each field is named here, never spread from the core's
 * types, so a field added to the tables reaches no client until it is added here and to the specification.
 */
import { describe, headerOf, json } from '../../handlers/Responses';
import { JSON_HEADERS } from '../../handlers/ResponseHeaders';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../../platform/handlers/LambdaTypes';
import { OrgEntry, RoleEntry as CoreRoleEntry } from '../../search/Lists';
import { ServiceProvider } from '../../services/ServiceProvider';

export type UnitEntry = {
  /** The unit's BU code */
  id: string;
  name: string;
  hrn: string;
  parentHrn?: string;
  active?: boolean;
};

export type RoleEntry = { hrn: string; name: string; description?: string };

const unitEntryOf = ({ id, name, hrn, parentHrn, active }: OrgEntry): UnitEntry => ({ id, name, hrn, parentHrn, active });
const roleEntryOf = ({ hrn, name, description }: CoreRoleEntry): RoleEntry => ({ hrn, name, description });

type Picklist = { etag: string; entries: (UnitEntry | RoleEntry)[] };

const read = async (list: 'orgs' | 'roles'): Promise<Picklist> => {
  const lists = ServiceProvider.getLists();
  if (list === 'orgs') {
    const { etag, entries } = await lists.orgs();
    return { etag, entries: entries.map(unitEntryOf) };
  }
  const { etag, entries } = await lists.roles();
  return { etag, entries: entries.map(roleEntryOf) };
};

/** A picklist: Huron's units (`orgs`) or roles, sorted by name, with an ETag, so a caller holding it gets a 304 */
export const answerPicklist = async (event: LambdaFunctionUrlEvent, list: 'orgs' | 'roles'): Promise<LambdaFunctionUrlResult> => {
  let picklist: Picklist;
  try {
    picklist = await read(list);
  } catch (error) {
    console.error(`Reading the ${list} failed: ${describe(error)}`);
    return json(503, { error: 'LISTS_UNAVAILABLE', message: `The ${list === 'orgs' ? 'units' : 'roles'} could not be read` });
  }
  const { etag, entries } = picklist;
  const cacheHeaders = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  const held = (headerOf(event, 'if-none-match') ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  if (held.includes(etag) || held.includes('*')) {
    return { statusCode: 304, headers: cacheHeaders };
  }
  const sorted = entries.sort((a, b) => a.name.localeCompare(b.name) || a.hrn.localeCompare(b.hrn));
  return { statusCode: 200, headers: { ...JSON_HEADERS, ...cacheHeaders }, body: JSON.stringify({ [list]: sorted }) };
};
