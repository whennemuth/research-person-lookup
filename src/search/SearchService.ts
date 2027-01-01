/**
 * The people search: which system to ask, how, and what was found. No Lambda or HTTP here, and nothing of the API's versions:
 * each version makes the criteria from its request, sets the options, and words the result (src/api/README.md).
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
 *
 * A search has one time limit for everything it asks (limits.timeMs): past it, the source being asked has failed to
 * answer. It must end before the Lambda is stopped, which would leave the caller without an answer and the audit
 * without the search.
 */
import { HuronPerson } from 'integration-huron-person';
import { within } from '../platform/TimeLimit';
import { CursorState, decodeCursor, encodeCursor, fingerprint } from './Cursor';
import { Condition, Group, INCLUDE_INACTIVE, PRIMARY_UNIT_ID, Query, UNIT_FIELDS, distribute, splitQuery } from './HuronQuery';
import { Lists, OrgEntry, OrgIndex } from './Lists';
import { titleConditions } from './PersonType';
import { CdmDisplayMapper, Display, SLIM_FIELDS, Slim, displayFromHuron, slimFromHuron } from './Records';
import { SearchCriteria, narrowsHuronSearch } from './SearchCriteria';
import { SearchProblem } from './SearchProblem';
import { CdmRecord, CdmSource, HuronSource, SourceError } from './Sources';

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
  /** More people match than the search will serve (the ceiling option): narrow it */
  truncated: boolean;
};

export type SearchResult = OnePerson | People;

export const isOnePerson = (result: SearchResult): result is OnePerson => 'display' in result;

/**
 * How a search behaves where versions of the API, or callers, may differ. Each option is named for what it does, never
 * for a version, and has no default: a new one doesn't compile until every version says what it wants.
 */
export type SearchOptions = {
  /** The caller may see a person's whole record (the person:full action) */
  fullRecords: boolean;
  /** The most people a search serves, page after page */
  ceiling: number;
};

export type SearchServiceParams = {
  cdm: CdmSource;
  huron: HuronSource;
  lists: Lists;
  cdmMapper: () => Promise<CdmDisplayMapper>;
  limits?: {
    /** The longest URL Huron is sent (for tests) */
    urlBudget?: number;
    /** How long a search may take in all; without it, as long as its sources do */
    timeMs?: number;
  };
};

/** When a search must have ended (Date.now()'s clock), if it has a time limit */
type Deadline = number | undefined;

const NO_ONE: People = { people: [], total: 0, truncated: false };

export class SearchService {
  private readonly urlBudget?: number;

  constructor(private readonly params: SearchServiceParams) {
    this.urlBudget = params.limits?.urlBudget;
  }

  /** Search, or throw a SearchProblem */
  async search(criteria: SearchCriteria, options: SearchOptions): Promise<SearchResult> {
    const timeMs = this.params.limits?.timeMs;
    const deadline: Deadline = timeMs === undefined ? undefined : Date.now() + timeMs;
    if (criteria.sourceIdentifier && !criteria.cursor) {
      return this.byBuid(criteria, options, deadline);
    }
    if (!narrowsHuronSearch(criteria)) {
      throw new SearchProblem({ kind: criteria.sourceIdentifier ? 'noNextPage' : 'nothingToSearchBy' });
    }
    return this.huronSearch(criteria, options, deadline);
  }

  /** Rule 1 */
  private async byBuid(criteria: SearchCriteria, options: SearchOptions, deadline: Deadline): Promise<SearchResult> {
    const buid = criteria.sourceIdentifier!;
    const record = await this.ask('cdm', deadline, () => this.params.cdm.byBuid(buid));
    if (record) {
      // The mapper reads the current terms from CDM the first time
      const [mapper, orgs] = await Promise.all([
        this.ask('cdm', deadline, () => this.params.cdmMapper()),
        this.params.lists.orgs()
      ]);
      return { source: 'cdm', display: mapper.display(record, orgs), ...(options.fullRecords ? { person: record } : {}) };
    }

    const group: Group = [{ field: 'sourceIdentifier', op: 'eq', value: buid }, ...this.inactive(criteria)];
    const found = await this.ask('huron', deadline, () => this.params.huron.search([group], 0, 10));
    if (found.people.length === 1) {
      return this.onePerson(found.people[0], options);
    }
    if (found.people.length > 1) {
      const orgs = await this.params.lists.orgs();
      return { people: found.people.map(person => slimFromHuron(person, orgs)), total: found.total, truncated: false };
    }
    return narrowsHuronSearch(criteria) ? this.huronSearch(criteria, options, deadline) : NO_ONE;
  }

  /** Rule 2, a page at a time */
  private async huronSearch(criteria: SearchCriteria, options: SearchOptions, deadline: Deadline): Promise<SearchResult> {
    const queries = await this.queries(criteria, deadline);
    const { pageSize } = criteria;
    const searchPrint = fingerprint(queries, pageSize);
    let state: CursorState = criteria.cursor
      ? decodeCursor(criteria.cursor, searchPrint, queries.length)
      : { f: searchPrint, q: 0, p: 0, n: 0 };

    for (let hops = 0; ; hops++) {
      const page = await this.ask('huron', deadline,
        () => this.params.huron.search(queries[state.q], state.p, pageSize, SLIM_FIELDS));

      // One person, on the first page of a one-query search: their display subset (and whole record), as for a BUID
      if (!criteria.cursor && queries.length === 1 && page.total === 1 && page.people.length === 1 && page.people[0].hrn) {
        const person = await this.ask('huron', deadline, () => this.params.huron.byHrn(page.people[0].hrn!));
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
      let truncated = knownTotal !== undefined && knownTotal > options.ceiling;
      if (next && served >= options.ceiling) {
        next = undefined;
        truncated = true;
      }
      const orgs = await this.params.lists.orgs();
      const seen = new Set<string>();
      const people = page.people
        .filter(person => !person.hrn || (!seen.has(person.hrn) && seen.add(person.hrn)))
        .slice(0, Math.max(0, options.ceiling - state.n))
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
  async queries(criteria: SearchCriteria, deadline?: Deadline): Promise<Query[]> {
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

    const units = criteria.org ? await this.unitAlternatives(criteria, deadline) : [];
    const roles = await this.roleAlternatives(criteria.roles, deadline);
    const groups = distribute(units, roles).map(group => [...group, ...common]);
    const queries = splitQuery(groups, this.urlBudget);
    if (queries.length > MAX_QUERIES) {
      throw new SearchProblem({ kind: 'tooManyQueries' });
    }
    return queries;
  }

  /** The unit in any of the three unit fields; with includeSubUnits, the units below it in the primary unit too */
  private async unitAlternatives(criteria: SearchCriteria, deadline: Deadline): Promise<Condition[][]> {
    const orgs = await this.ask('huron', deadline, () => this.params.lists.orgs());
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
        throw new SearchProblem({ kind: 'unknownUnit', by: 'id' });
      }
      return entry;
    }
    const entries = orgs.byName(org.name);
    if (!entries.length) {
      throw new SearchProblem({ kind: 'unknownUnit', by: 'name' });
    }
    if (entries.length > 1) {
      throw new SearchProblem({ kind: 'ambiguousUnit', ids: entries.map(entry => entry.id) });
    }
    return entries[0];
  }

  private async roleAlternatives(roles: string[], deadline: Deadline): Promise<Condition[][]> {
    if (!roles.length) {
      return [];
    }
    const index = await this.ask('huron', deadline, () => this.params.lists.roles());
    const resolved = roles.map(role => index.resolve(role));
    const unknown = resolved.filter(role => !role).length;
    if (unknown) {
      throw new SearchProblem({ kind: 'unknownRoles', count: unknown });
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

  /**
   * Ask a source, for as long as the search has left; a failure, or no answer by then, becomes a problem that names the
   * source and its status, nothing more
   */
  private async ask<T>(source: 'cdm' | 'huron', deadline: Deadline, call: () => Promise<T>): Promise<T> {
    try {
      return await (deadline === undefined ? call() : within(deadline - Date.now(), call));
    } catch (error) {
      if (error instanceof SearchProblem) {
        throw error;
      }
      const status = error instanceof SourceError && error.status ? { status: error.status } : {};
      throw new SearchProblem({ kind: 'sourceFailed', source, ...status });
    }
  }
}
