/**
 * The search: which system to ask, how, and what to answer. No Lambda or HTTP here; both handlers call it.
 *
 * Rules (the plan's "Search rules"):
 * 1. sourceIdentifier given: CDM by BUID; found, that person and stop (other parameters ignored). Not found, Huron by
 *    sourceIdentifier. Not found, the other parameters (rule 2) if they narrow the search, else no result.
 * 2. Otherwise one Huron search, every parameter and-ed: a unit in any of its three unit fields (and with
 *    includeSubUnits, the units below it in the primary unit), roles joined by or, personType by title. Written
 *    distributed (src/search/HuronQuery.ts), and split over several queries when one would pass the URL budget or
 *    name a unit field twice (a unit with several roles).
 *
 * One person found: their display subset, and their whole record for a caller allowed full records. Several: slim
 * records a page at a time, with a cursor for the next page, up to a ceiling.
 */
import { HuronPerson } from 'integration-huron-person';
import { CursorState, decodeCursor, encodeCursor, fingerprint } from './Cursor';
import { Condition, Group, INCLUDE_INACTIVE, PRIMARY_UNIT_ID, Query, UNIT_FIELDS, distribute, splitQuery } from './HuronQuery';
import { Lists, OrgEntry, OrgIndex } from './Lists';
import { titleConditions } from './PersonType';
import { CdmDisplayMapper, Display, SLIM_FIELDS, Slim, displayFromHuron, slimFromHuron } from './Records';
import { SearchCriteria, narrowsHuronSearch, parseSearchRequest } from './SearchRequest';
import { SearchError } from './SearchError';
import { CdmRecord, CdmSource, HuronSource, SourceError } from './Sources';

/** The most people a search serves, page after page: past it, narrow the search */
export const SEARCH_CEILING = 2000;
/** Sub-units go to Huron in `in` lists of this many ids (fewer when they are long: fitGroup()) */
export const SUB_UNIT_BATCH = 50;
/** The most Huron queries one search may take */
export const MAX_QUERIES = 100;
/** A page of a split search that comes back empty moves on to the next query, at most this many times a request */
const MAX_EMPTY_HOPS = 5;

export type OnePerson = {
  source: 'cdm' | 'huron';
  display: Display;
  /** The whole record, only for a caller allowed full records */
  person?: CdmRecord | HuronPerson;
};

export type People = {
  people: Slim[];
  /** How many people the search matches; absent when it is split over several queries (they may overlap) */
  total?: number;
  /** For the next page; absent on the last */
  cursor?: string;
  /** More people match than the search will serve (SEARCH_CEILING): narrow it */
  truncated: boolean;
};

export type SearchResult = OnePerson | People;

export const isOnePerson = (result: SearchResult): result is OnePerson => 'display' in result;

export type SearchOptions = {
  /** The caller may see a person's whole record (the person:full action) */
  fullRecords: boolean;
};

export type SearchServiceParams = {
  cdm: CdmSource;
  huron: HuronSource;
  lists: Lists;
  cdmMapper: () => Promise<CdmDisplayMapper>;
  /** Overrides, for tests */
  limits?: { ceiling?: number; urlBudget?: number };
};

const NO_ONE: People = { people: [], total: 0, truncated: false };

export class SearchService {
  private readonly ceiling: number;
  private readonly urlBudget?: number;

  constructor(private readonly params: SearchServiceParams) {
    this.ceiling = params.limits?.ceiling ?? SEARCH_CEILING;
    this.urlBudget = params.limits?.urlBudget;
  }

  /** Search with a request body (unchecked), or throw a SearchError */
  async search(body: unknown, options: SearchOptions): Promise<SearchResult> {
    const criteria = parseSearchRequest(body);
    if (criteria.sourceIdentifier && !criteria.cursor) {
      return this.byBuid(criteria, options);
    }
    if (!narrowsHuronSearch(criteria)) {
      throw new SearchError(400, 'BAD_CURSOR', 'A search by sourceIdentifier alone has no next page');
    }
    return this.huronSearch(criteria, options);
  }

  /** Rule 1 */
  private async byBuid(criteria: SearchCriteria, options: SearchOptions): Promise<SearchResult> {
    const buid = criteria.sourceIdentifier!;
    const record = await this.ask('cdm', () => this.params.cdm.byBuid(buid));
    if (record) {
      const [mapper, orgs] = await Promise.all([this.params.cdmMapper(), this.params.lists.orgs()]);
      return { source: 'cdm', display: mapper.display(record, orgs), ...(options.fullRecords ? { person: record } : {}) };
    }

    const group: Group = [{ field: 'sourceIdentifier', op: 'eq', value: buid }, ...this.inactive(criteria)];
    const found = await this.ask('huron', () => this.params.huron.search([group], 0, 10));
    if (found.people.length === 1) {
      return this.onePerson(found.people[0], options);
    }
    if (found.people.length > 1) {
      const orgs = await this.params.lists.orgs();
      return { people: found.people.map(person => slimFromHuron(person, orgs)), total: found.total, truncated: false };
    }
    return narrowsHuronSearch(criteria) ? this.huronSearch(criteria, options) : NO_ONE;
  }

  /** Rule 2, a page at a time */
  private async huronSearch(criteria: SearchCriteria, options: SearchOptions): Promise<SearchResult> {
    const queries = await this.queries(criteria);
    const { pageSize } = criteria;
    const searchPrint = fingerprint(queries, pageSize);
    let state: CursorState = criteria.cursor
      ? decodeCursor(criteria.cursor, searchPrint, queries.length)
      : { f: searchPrint, q: 0, p: 0, n: 0 };

    for (let hops = 0; ; hops++) {
      const page = await this.ask('huron', () => this.params.huron.search(queries[state.q], state.p, pageSize, SLIM_FIELDS));

      // One person, on the first page of a one-query search: their display subset (and whole record), as for a BUID
      if (!criteria.cursor && queries.length === 1 && page.total === 1 && page.people.length === 1 && page.people[0].hrn) {
        const person = await this.ask('huron', () => this.params.huron.byHrn(page.people[0].hrn!));
        if (person) {
          return this.onePerson(person, options);
        }
      }

      const served = state.n + page.people.length;
      const lastOfQuery = page.people.length < pageSize || (state.p + 1) * pageSize >= page.total;
      let next: CursorState | undefined = !lastOfQuery
        ? { f: searchPrint, q: state.q, p: state.p + 1, n: served }
        : state.q + 1 < queries.length ? { f: searchPrint, q: state.q + 1, p: 0, n: served } : undefined;

      // A split search's query that matched no one: go on to the next, rather than answer an empty page
      if (!page.people.length && next && hops < MAX_EMPTY_HOPS) {
        state = next;
        continue;
      }

      const knownTotal = queries.length === 1 ? page.total : undefined;
      let truncated = knownTotal !== undefined && knownTotal > this.ceiling;
      if (next && served >= this.ceiling) {
        next = undefined;
        truncated = true;
      }
      const orgs = await this.params.lists.orgs();
      const seen = new Set<string>();
      const people = page.people
        .filter(person => !person.hrn || (!seen.has(person.hrn) && seen.add(person.hrn)))
        .slice(0, Math.max(0, this.ceiling - state.n))
        .map(person => slimFromHuron(person, orgs));
      return {
        people,
        ...(knownTotal !== undefined ? { total: knownTotal } : {}),
        ...(next ? { cursor: encodeCursor(next) } : {}),
        truncated
      };
    }
  }

  /** The search's Huron queries: every parameter's conditions, distributed over the unit and role alternatives */
  async queries(criteria: SearchCriteria): Promise<Query[]> {
    const common: Condition[] = [];
    if (criteria.email) {
      common.push({ field: 'contactInformation.email', op: 'eq', value: criteria.email });
    }
    if (criteria.firstName) {
      common.push({ field: 'firstName', op: 'eq', value: criteria.firstName });
    }
    if (criteria.lastName) {
      common.push({ field: 'lastName', op: 'eq', value: criteria.lastName });
    }
    if (criteria.personType) {
      common.push(...titleConditions(criteria.personType));
    }
    common.push(...this.inactive(criteria));

    const units = criteria.org ? await this.unitAlternatives(criteria) : [];
    const roles = await this.roleAlternatives(criteria.roles);
    const groups = distribute(units, roles).map(group => [...group, ...common]);
    const queries = splitQuery(groups, this.urlBudget);
    if (queries.length > MAX_QUERIES) {
      throw new SearchError(400, 'TOO_BROAD', 'The search would take too many Huron queries: name fewer roles, or a smaller unit');
    }
    return queries;
  }

  /** The unit in any of the three unit fields; with includeSubUnits, the units below it in the primary unit too */
  private async unitAlternatives(criteria: SearchCriteria): Promise<Condition[][]> {
    const orgs = await this.ask('huron', () => this.params.lists.orgs());
    const unit = this.resolveUnit(criteria.org!, orgs);
    const [primary, ...others] = UNIT_FIELDS;
    const otherUnits: Condition[][] = others.map(field => [{ field, op: 'eq', value: unit.hrn }]);
    const below = criteria.includeSubUnits ? orgs.descendantsOf(unit.hrn).map(entry => entry.id) : [];
    if (!below.length) {
      return [[{ field: primary, op: 'eq', value: unit.hrn }], ...otherUnits];
    }
    // The unit goes in the list with those below it, by id: Huron counts only the last of a list of HRNs
    const wanted = [unit.id, ...below];
    const batches: Condition[][] = [];
    for (let start = 0; start < wanted.length; start += SUB_UNIT_BATCH) {
      batches.push([{ field: PRIMARY_UNIT_ID, op: 'in', value: wanted.slice(start, start + SUB_UNIT_BATCH).join(',') }]);
    }
    return [...batches, ...otherUnits];
  }

  private resolveUnit(org: { id: string } | { name: string }, orgs: OrgIndex): OrgEntry {
    if ('id' in org) {
      const entry = orgs.byId(org.id);
      if (!entry) {
        throw new SearchError(400, 'UNKNOWN_ORG', 'orgId is not a unit in the org table');
      }
      return entry;
    }
    const entries = orgs.byName(org.name);
    if (!entries.length) {
      throw new SearchError(400, 'UNKNOWN_ORG', 'orgName is not a unit in the org table (give the whole name)');
    }
    if (entries.length > 1) {
      throw new SearchError(400, 'AMBIGUOUS_ORG',
        `orgName names ${entries.length} units: give orgId instead (${entries.map(entry => entry.id).join(', ')})`);
    }
    return entries[0];
  }

  private async roleAlternatives(roles: string[]): Promise<Condition[][]> {
    if (!roles.length) {
      return [];
    }
    const index = await this.ask('huron', () => this.params.lists.roles());
    const resolved = roles.map(role => index.resolve(role));
    const unknown = resolved.filter(role => !role).length;
    if (unknown) {
      throw new SearchError(400, 'UNKNOWN_ROLE', `${unknown} of the roles given ${unknown === 1 ? 'is' : 'are'} not in the role table`);
    }
    return [...new Set(resolved.map(role => role!.hrn))].map(hrn => [{ field: 'roles', op: 'eq', value: hrn }]);
  }

  /** Huron leaves inactive people out unless asked; the flag goes in every group, as a split search sends them apart */
  private inactive(criteria: SearchCriteria): Condition[] {
    return criteria.includeInactive ? [{ field: INCLUDE_INACTIVE, op: 'eq', value: 'true' }] : [];
  }

  private async onePerson(person: HuronPerson, options: SearchOptions): Promise<OnePerson> {
    const orgs = await this.params.lists.orgs();
    return { source: 'huron', display: displayFromHuron(person, orgs), ...(options.fullRecords ? { person } : {}) };
  }

  /** Ask a source; a failure becomes a 502 that names the source and its status, nothing more */
  private async ask<T>(source: 'cdm' | 'huron', call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof SearchError) {
        throw error;
      }
      const name = source === 'cdm' ? 'The BU CDM API' : 'Huron';
      const status = error instanceof SourceError && error.status ? ` (HTTP ${error.status})` : '';
      throw new SearchError(502, 'SOURCE_ERROR', `${name} did not answer the search${status}`);
    }
  }
}
