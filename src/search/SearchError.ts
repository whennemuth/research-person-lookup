/**
 * A search refused or failed, with the HTTP status and code a route answers with. Its message is shown to the caller
 * and may be logged, so it never carries a searched value (a BUID, an email, a name): name the parameter instead.
 */
export type SearchErrorCode =
  | 'INVALID_SEARCH'   // a parameter is malformed, or the combination isn't allowed
  | 'UNKNOWN_ORG'      // orgId or orgName isn't in the org table
  | 'AMBIGUOUS_ORG'    // orgName names more than one unit
  | 'UNKNOWN_ROLE'     // a role isn't in the role table
  | 'TOO_BROAD'        // the search would take too many Huron queries
  | 'BAD_CURSOR'       // the cursor is malformed, or belongs to another search
  | 'SOURCE_ERROR';    // CDM or Huron failed to answer

export class SearchError extends Error {
  constructor(readonly status: number, readonly code: SearchErrorCode, message: string) {
    super(message);
    this.name = 'SearchError';
  }

  /** The body a route answers with */
  toBody(): { error: SearchErrorCode; message: string } {
    return { error: this.code, message: this.message };
  }
}

/** 400 INVALID_SEARCH */
export const invalid = (message: string): SearchError => new SearchError(400, 'INVALID_SEARCH', message);
