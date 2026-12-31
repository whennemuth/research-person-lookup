/**
 * Why a search stopped, as the search core says it: what happened and the facts of it, with no HTTP status, code or
 * parameter name, which belong to a version of the API (src/api/v1/Errors.ts words them for version 1). It may be
 * logged, so it never carries a searched value (a BUID, an email, a name).
 */
export type Problem =
  /** The unit given isn't in the org table */
  | { kind: 'unknownUnit'; by: 'id' | 'name' }
  /** The name given is that of several units: their ids */
  | { kind: 'ambiguousUnit'; ids: string[] }
  /** Roles given that aren't in the role table: how many */
  | { kind: 'unknownRoles'; count: number }
  /** The search would take more Huron queries than one search may */
  | { kind: 'tooManyQueries' }
  /** The search can't be made short enough for Huron to take */
  | { kind: 'tooLong' }
  /** The cursor isn't one a page gave */
  | { kind: 'malformedCursor' }
  /** The cursor is another search's */
  | { kind: 'otherSearchsCursor' }
  /** A cursor given with a BUID alone, which has only one page */
  | { kind: 'noNextPage' }
  /** Nothing given that narrows the search: it would match everyone, or most of BU */
  | { kind: 'nothingToSearchBy' }
  /** CDM or Huron failed to answer, with this HTTP status if it gave one */
  | { kind: 'sourceFailed'; source: 'cdm' | 'huron'; status?: number };

export class SearchProblem extends Error {
  constructor(readonly problem: Problem) {
    super(`The search stopped: ${JSON.stringify(problem)}`);
    this.name = 'SearchProblem';
  }
}
