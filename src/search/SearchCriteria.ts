/**
 * What a search asks for, as the search core takes it: checked and normalized. A version of the API makes it from its
 * own request (src/api/v1/PeopleSearchRequest.ts for version 1).
 */
import { PersonType } from './PersonType';

export type SearchCriteria = {
  /** A BUID, in upper case */
  sourceIdentifier?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  org?: { id: string } | { name: string };
  personType?: PersonType;
  /** Huron roles, by HRN or name: people holding any of them */
  roles: string[];
  /** Include people Huron marks inactive */
  includeInactive: boolean;
  /** Also match people whose primary unit is below the unit given */
  includeSubUnits: boolean;
  pageSize: number;
  /** From the previous page, to get the next */
  cursor?: string;
};

/** Whether the criteria name anything for Huron to search by besides personType (which alone would match most of BU) */
export const narrowsHuronSearch = (criteria: SearchCriteria): boolean =>
  Boolean(criteria.email || criteria.firstName || criteria.lastName || criteria.org || criteria.roles.length);
