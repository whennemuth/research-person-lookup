/**
 * How version 1 says that a search was refused or failed: the HTTP status, the code and the words, for its own checks
 * of the request and for each problem the search core reports. The words name the parameter, never the value given: the
 * page shows them with its own labels in place of the parameters' names (inFormWords() in templates/page.js).
 */
import { Problem } from '../../search/SearchProblem';

export type SearchErrorCode =
  | 'INVALID_SEARCH'   // a parameter is malformed, or the combination isn't allowed
  | 'UNKNOWN_ORG'      // orgId or orgName isn't in the org table
  | 'AMBIGUOUS_ORG'    // orgName names more than one unit
  | 'UNKNOWN_ROLE'     // a role isn't in the role table
  | 'TOO_BROAD'        // the search would take too many Huron queries
  | 'BAD_CURSOR'       // the cursor is malformed, or belongs to another search
  | 'SOURCE_ERROR';    // CDM or Huron failed to answer

export class Refusal extends Error {
  constructor(readonly status: number, readonly code: SearchErrorCode, message: string) {
    super(message);
    this.name = 'Refusal';
  }

  /** The body a route answers with */
  toBody(): { error: SearchErrorCode; message: string } {
    return { error: this.code, message: this.message };
  }
}

/** 400 INVALID_SEARCH */
export const invalid = (message: string): Refusal => new Refusal(400, 'INVALID_SEARCH', message);

export const NOTHING_TO_SEARCH_BY = 'Give at least one of sourceIdentifier, email, firstName, lastName, orgId, orgName or roles';

/** The refusal for a problem of the search core. A new kind of problem doesn't compile until it has one */
export const refusalOf = (problem: Problem): Refusal => {
  switch (problem.kind) {
    case 'unknownUnit':
      return new Refusal(400, 'UNKNOWN_ORG', problem.by === 'id' ? 'orgId is not a known unit' : 'orgName is not a known unit (give the whole name)');
    case 'ambiguousUnit':
      return new Refusal(400, 'AMBIGUOUS_ORG', `orgName names ${problem.ids.length} units: give orgId instead (${problem.ids.join(', ')})`);
    case 'unknownRoles':
      return new Refusal(400, 'UNKNOWN_ROLE', `${problem.count} of the roles given ${problem.count === 1 ? 'is' : 'are'} not in the role table`);
    case 'tooManyQueries':
      return new Refusal(400, 'TOO_BROAD', 'The search would take too many Huron queries: name fewer roles, or a smaller unit');
    case 'tooLong':
      return new Refusal(400, 'TOO_BROAD', 'The search is too long for Huron to take: give fewer or shorter values');
    case 'malformedCursor':
      return new Refusal(400, 'BAD_CURSOR', 'The cursor is not one a previous page gave');
    case 'otherSearchsCursor':
      return new Refusal(400, 'BAD_CURSOR', 'The cursor belongs to a search with other parameters: send the same parameters with it');
    case 'noNextPage':
      return new Refusal(400, 'BAD_CURSOR', 'A search by sourceIdentifier alone has no next page');
    case 'nothingToSearchBy':
      return invalid(NOTHING_TO_SEARCH_BY);
    case 'sourceFailed':
      return new Refusal(502, 'SOURCE_ERROR',
        `${problem.source === 'cdm' ? 'The BU CDM API' : 'Huron'} did not answer the search${problem.status ? ` (HTTP ${problem.status})` : ''}`);
  }
};
