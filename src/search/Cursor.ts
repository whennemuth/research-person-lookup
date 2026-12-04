/**
 * The cursor a page of several people carries to fetch the next: which of the search's Huron queries it is on, the
 * page within it, and how many people have been served so far. A search split over several queries pages through
 * them in turn. The cursor names its search by a fingerprint (a hash of the queries and page size), so a cursor sent
 * with other parameters is refused rather than paging a different search.
 */
import { createHash } from 'crypto';
import { Query } from './HuronQuery';
import { SearchError } from './SearchError';

export type CursorState = {
  /** The search's fingerprint */
  f: string;
  /** Which query */
  q: number;
  /** The page within it */
  p: number;
  /** People served before this page */
  n: number;
};

export const fingerprint = (queries: Query[], pageSize: number): string =>
  createHash('sha256').update(JSON.stringify({ queries, pageSize })).digest('base64url').slice(0, 16);

export const encodeCursor = (state: CursorState): string => Buffer.from(JSON.stringify(state)).toString('base64url');

const badCursor = (message: string): SearchError => new SearchError(400, 'BAD_CURSOR', message);

export const decodeCursor = (cursor: string, expectedFingerprint: string, queryCount: number): CursorState => {
  let state: Partial<CursorState>;
  try {
    state = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw badCursor('The cursor is not one a previous page gave');
  }
  const { f, q, p, n } = state ?? {};
  if (typeof f !== 'string' || ![q, p, n].every(value => Number.isInteger(value) && (value as number) >= 0)) {
    throw badCursor('The cursor is not one a previous page gave');
  }
  if (f !== expectedFingerprint || (q as number) >= queryCount) {
    throw badCursor('The cursor belongs to a search with other parameters: send the same parameters with it');
  }
  return { f, q: q as number, p: p as number, n: n as number };
};
