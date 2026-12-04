/**
 * Huron person filters: the one place the search's conditions become Huron's query syntax.
 *
 * A search is a list of `and`-groups joined by `or` (disjunctive normal form). Huron has no parentheses: it orders
 * filters by priority, each filter's `and`/`or` joins it to the next, and `and` binds tighter than `or` (Phase 0). So
 * `A(and) B(or) C(and) D` is `(A and B) or (C and D)`, and a group is written as its conditions joined by `and`, the
 * last of them carrying the `or` to the next group. A field may appear in several groups, at different priorities.
 *
 * The CDN in front of Huron refuses a request whose query runs past about 2,100 characters (a 403 before Huron sees
 * it). splitQuery() packs the groups into as few queries as keep each query's filters within URL_BUDGET.
 */
import { SearchError } from './SearchError';

export type Op = 'eq' | 'neq' | 'in';
export type Condition = { field: string; op: Op; value: string };
/** Conditions that all hold */
export type Group = Condition[];
/** Groups of which any holds: one Huron request */
export type Query = Group[];

export const PERSONS_PATH = '/api/v2/persons';

/** The most characters a query's encoded filters may take (the CDN's limit is about 2,100 for the whole query) */
export const URL_BUDGET = 1800;

/** Encode a filter value: each part of an `in` list on its own (the commas stay), anything else whole */
const encodeValue = ({ op, value }: Condition): string => op === 'in'
  ? value.split(',').map(part => encodeURIComponent(part.trim())).join(',')
  : encodeURIComponent(value);

/** The query's filter parameters, in priority order, names and values as they go on the URL */
export const filterParams = (query: Query): [string, string][] => {
  const params: [string, string][] = [];
  let priority = 0;
  query.forEach((group, groupIndex) => {
    group.forEach((condition, index) => {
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

/**
 * Pack groups into queries, in order, each within the budget (a group too long alone is first fitted: fitGroup()).
 */
export const splitQuery = (groups: Group[], budget: number = URL_BUDGET): Query[] => {
  const queries: Query[] = [];
  let current: Query = [];
  for (const group of groups.flatMap(candidate => fitGroup(candidate, budget))) {
    if (current.length && filterLength([...current, group]) > budget) {
      queries.push(current);
      current = [];
    }
    current.push(group);
  }
  if (current.length) {
    queries.push(current);
  }
  return queries;
};

/** Every combination of one alternative from each list, each combination's conditions together (a list of none is skipped) */
export const distribute = (...alternatives: Condition[][][]): Group[] => alternatives
  .filter(list => list.length)
  .reduce<Group[]>((groups, list) => groups.flatMap(group => list.map(alternative => [...group, ...alternative])), [[]]);
