/**
 * The systems of record the search asks, as interfaces: the BU CDM source API (by BUID only) and Huron. Each has a
 * real implementation (src/search/live/) and an offline stand-in over the sample people (src/services/offline/).
 * The real ones log each request's URL and status (src/search/live/RequestLog.ts), never a record.
 */
import { HuronPerson } from 'integration-huron-person';
import { Query } from './HuronQuery';

/** A CDM person record, as the CDM API returns it */
export type CdmRecord = { personid: string; [field: string]: unknown };

export interface CdmSource {
  /** The person with that BUID, or undefined */
  byBuid(buid: string): Promise<CdmRecord | undefined>;
}

export type HuronPage = { people: HuronPerson[]; total: number };

export interface HuronSource {
  /**
   * One page of the people matching a query. Pages count from 0 (Huron's pagination[offset] is a page number).
   * @param includeFields Only these fields of each person; all of them when omitted
   */
  search(query: Query, page: number, pageSize: number, includeFields?: string[]): Promise<HuronPage>;
  /** The person with that HRN, every field, or undefined */
  byHrn(hrn: string): Promise<HuronPerson | undefined>;
}

/** A source failed to answer: its HTTP status if it gave one. The message never carries a URL or a searched value. */
export class SourceError extends Error {
  constructor(readonly source: 'cdm' | 'huron', readonly status: number | undefined, message: string) {
    super(message);
    this.name = 'SourceError';
  }
}
