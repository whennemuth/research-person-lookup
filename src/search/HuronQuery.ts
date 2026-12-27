/**
 * Huron person filters: the one place the search's conditions become Huron's query syntax.
 *
 * A search is a list of `and`-groups joined by `or` (disjunctive normal form). Huron has no parentheses: it orders
 * filters by priority, each filter's `and`/`or` joins it to the next, and `and` binds tighter than `or` (Phase 0). So
 * `A(and) B(or) C(and) D` is `(A and B) or (C and D)`, and a group is written as its conditions joined by `and`, the
 * last of them carrying the `or` to the next group. A field may appear in several groups, at different priorities.
 *
 * includeInactive is not a condition to Huron but a setting, which it takes out along with its `and`/`or`. Last in a
 * group it would take the `or` with it, and the groups would be `and`-ed, matching hardly anyone (measured against
 * Huron, 2026-12-27). So it is written first in its group, wherever the caller put it.
 *
 * Huron also sorts the priorities as text, so past ten filters counted from 0 the groups were mixed up, without an error
 * (measured 2026-12-27). So priorities count from FIRST_PRIORITY.
 *
 * Two things limit what one request may hold, so splitQuery() packs the groups into as few queries as keep to both:
 * - the CDN in front of Huron refuses a query that runs past about 2,100 characters (a 403 before Huron sees it);
 * - Huron refuses a request that names a unit field twice (a 400, "An item with the same key has already been added":
 *   measured 2026-12-27). Names, titles and roles may repeat, and so may an email that follows another condition.
 */
import { SearchError } from './SearchError';

export type Op = 'eq' | 'neq' | 'in';
export type Condition = { field: string; op: Op; value: string };
/** Conditions that all hold */
export type Group = Condition[];
/** Groups of which any holds: one Huron request */
export type Query = Group[];

export const PERSONS_PATH = '/api/v2/persons';

/** Asks Huron for inactive people too: sent as a filter, but a setting for the whole request (filterParams()) */
export const INCLUDE_INACTIVE = 'includeInactive';

/**
 * A person's three units, by HRN. Huron answers a request that names one of these fields twice with a 400
 * (splitQuery()), and counts only the last value of an `in` list of them: list units by PRIMARY_UNIT_ID instead.
 */
export const UNIT_FIELDS = ['organization.hrn', 'secondaryUnit.hrn', 'additionalUnit.hrn'];

/** A person's primary unit by its id (its BU code), which Huron takes an `in` list of, more than once in a request too */
export const PRIMARY_UNIT_ID = 'organization.id';

/** The first filter's priority: Huron sorts priorities as text ("10" before "2"), so all must have as many digits */
const FIRST_PRIORITY = 100;

/** The most characters a query's encoded filters may take (the CDN's limit is about 2,100 for the whole query) */
export const URL_BUDGET = 1800;

/** Encode a filter value: each part of an `in` list on its own (the commas stay), anything else whole */
const encodeValue = ({ op, value }: Condition): string => op === 'in'
  ? value.split(',').map(part => encodeURIComponent(part.trim())).join(',')
  : encodeURIComponent(value);

/** A group with includeInactive first, so that a condition Huron keeps carries the group's `or` */
const settingFirst = (group: Group): Group => [
  ...group.filter(({ field }) => field === INCLUDE_INACTIVE),
  ...group.filter(({ field }) => field !== INCLUDE_INACTIVE)
];

/** The query's filter parameters, in priority order, names and values as they go on the URL */
export const filterParams = (query: Query): [string, string][] => {
  const params: [string, string][] = [];
  let priority = FIRST_PRIORITY;
  query.forEach((group, groupIndex) => {
    settingFirst(group).forEach((condition, index) => {
      const joinsNextGroup = index === group.length - 1 && groupIndex < query.length - 1;
      params.push([`filter[${priority++}!${condition.field}!${joinsNextGroup ? 'or' : 'and'}]`, `${condition.op}:${encodeValue(condition)}`]);
    });
  });
  return params;
};

/** Parameters as a query string (names unencoded: Huron wants its brackets and exclamation marks as they are) */
export const queryString = (params: [string, string][]): string => params.map(([name, value]) => `${name}=${value}`).join('&');

/** The encoded length of a query's filters */
export const filterLength = (query: Query): number => queryString(filterParams(query)).length;

/**
 * A group within the budget: as it is, or with its longest `in` list halved (and again) into groups that each fit,
 * which match the same people between them. A group that no halving brings within the budget can't be sent.
 */
export const fitGroup = (group: Group, budget: number): Group[] => {
  if (filterLength([group]) <= budget) {
    return [group];
  }
  const lists = group
    .map((condition, index) => ({ index, values: condition.op === 'in' ? condition.value.split(',') : [] }))
    .filter(({ values }) => values.length > 1)
    .sort((a, b) => b.values.length - a.values.length);
  if (!lists.length) {
    throw new SearchError(400, 'TOO_BROAD', 'The search is too long for Huron to take: give fewer or shorter values');
  }
  const { index, values } = lists[0];
  const half = Math.ceil(values.length / 2);
  return [values.slice(0, half), values.slice(half)].flatMap(part => fitGroup(
    group.map((condition, at) => at === index ? { ...condition, value: part.join(',') } : condition), budget));
};

const unitFields = (groups: Group[]): string[] => groups.flat().map(({ field }) => field).filter(field => UNIT_FIELDS.includes(field));

/**
 * Pack groups into queries, each group into the first with room for it: within the budget (a group too long alone is
 * first fitted: fitGroup()), and no unit field named twice.
 */
export const splitQuery = (groups: Group[], budget: number = URL_BUDGET): Query[] => {
  const queries: Query[] = [];
  for (const group of groups.flatMap(candidate => fitGroup(candidate, budget))) {
    const named = unitFields([group]);
    const roomy = queries.find(query =>
      !unitFields(query).some(field => named.includes(field)) && filterLength([...query, group]) <= budget);
    if (roomy) {
      roomy.push(group);
    } else {
      queries.push([group]);
    }
  }
  return queries;
};

/** Every combination of one alternative from each list, each combination's conditions together (a list of none is skipped) */
export const distribute = (...alternatives: Condition[][][]): Group[] => alternatives
  .filter(list => list.length)
  .reduce<Group[]>((groups, list) => groups.flatMap(group => list.map(alternative => [...group, ...alternative])), [[]]);
