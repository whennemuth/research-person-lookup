/**
 * The search's parameters: what a caller may send (a JSON body), checked and normalized into SearchCriteria.
 * Error messages name the parameter, never the value given. The page shows them with its own labels in place of the
 * parameters' names (inFormWords() in templates/page.js), and grays out the combinations refused here that it can.
 */
import { PERSON_TYPES, PersonType, isPersonType } from './PersonType';
import { invalid } from './SearchError';

/** The most roles a search may give (each multiplies the Huron filter groups) */
export const MAX_ROLES = 5;
export const DEFAULT_PAGE_SIZE = 100;
/** Huron answers a 200-person page in 150-800 ms (Phase 0) */
export const MAX_PAGE_SIZE = 200;

/** The longest name or unit code taken */
export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_ORG_NAME_LENGTH = 200;
const BUID = /^U\d{8}$/i;

export type SearchRequest = {
  sourceIdentifier?: string;
  /** An alias of sourceIdentifier */
  personid?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  orgId?: string;
  orgName?: string;
  personType?: PersonType;
  /** Huron roles, by HRN or name */
  roles?: string | string[];
  /** Include people Huron marks inactive (left out by default, as Huron does) */
  includeInactive?: boolean;
  /** Also match people whose primary unit is below the unit given */
  includeSubUnits?: boolean;
  pageSize?: number;
  /** From the previous page's response, to get the next */
  cursor?: string;
};

export const SEARCH_PARAMETERS: (keyof SearchRequest)[] = ['sourceIdentifier', 'personid', 'email', 'firstName', 'lastName',
  'orgId', 'orgName', 'personType', 'roles', 'includeInactive', 'includeSubUnits', 'pageSize', 'cursor'];

export type SearchCriteria = {
  sourceIdentifier?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  org?: { id: string } | { name: string };
  personType?: PersonType;
  roles: string[];
  includeInactive: boolean;
  includeSubUnits: boolean;
  pageSize: number;
  cursor?: string;
};

/** Whether the criteria name anything for Huron to search by besides personType (which alone would match most of BU) */
export const narrowsHuronSearch = (criteria: SearchCriteria): boolean =>
  Boolean(criteria.email || criteria.firstName || criteria.lastName || criteria.org || criteria.roles.length);

const text = (body: Record<string, unknown>, name: keyof SearchRequest, maxLength: number): string | undefined => {
  const value = body[name];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw invalid(`${name} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw invalid(`${name} is longer than ${maxLength} characters`);
  }
  return trimmed || undefined;
};

const flag = (body: Record<string, unknown>, name: keyof SearchRequest): boolean => {
  const value = body[name];
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw invalid(`${name} must be true or false`);
  }
  return value;
};

const rolesOf = (value: unknown): string[] => {
  if (value === undefined || value === null) {
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  if (list.some(role => typeof role !== 'string')) {
    throw invalid('roles must be a role (an HRN or a name) or a list of them');
  }
  const roles = [...new Set((list as string[]).map(role => role.trim()).filter(Boolean))];
  if (roles.length > MAX_ROLES) {
    throw invalid(`roles may name at most ${MAX_ROLES} roles`);
  }
  return roles;
};

/** Check a request body and normalize it, or throw a 400 SearchError saying what's wrong */
export const parseSearchRequest = (body: unknown): SearchCriteria => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('The search must be a JSON object of parameters');
  }
  const request = body as Record<string, unknown>;
  const unknown = Object.keys(request).filter(name => !SEARCH_PARAMETERS.includes(name as keyof SearchRequest));
  if (unknown.length) {
    throw invalid(`Unknown parameter(s): ${unknown.join(', ')} (known: ${SEARCH_PARAMETERS.join(', ')})`);
  }

  const sourceIdentifier = text(request, 'sourceIdentifier', 9);
  const personid = text(request, 'personid', 9);
  if (sourceIdentifier && personid && sourceIdentifier.toUpperCase() !== personid.toUpperCase()) {
    throw invalid('sourceIdentifier and personid are the same parameter: give one');
  }
  const buid = (sourceIdentifier ?? personid)?.toUpperCase();
  if (buid && !BUID.test(buid)) {
    throw invalid('sourceIdentifier (personid) must be U and eight digits');
  }

  const email = text(request, 'email', MAX_EMAIL_LENGTH);
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw invalid('email must be a whole email address');
  }

  const orgId = text(request, 'orgId', MAX_NAME_LENGTH);
  const orgName = text(request, 'orgName', MAX_ORG_NAME_LENGTH);
  if (orgId && orgName) {
    throw invalid('Give orgId or orgName, not both');
  }

  const personType = request.personType;
  if (personType !== undefined && personType !== null && !isPersonType(personType)) {
    throw invalid(`personType must be one of ${PERSON_TYPES.join(', ')}`);
  }

  const pageSize = request.pageSize ?? DEFAULT_PAGE_SIZE;
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw invalid(`pageSize must be a whole number from 1 to ${MAX_PAGE_SIZE}`);
  }

  const cursor = request.cursor ?? undefined;
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor)) {
    throw invalid('cursor must be the cursor a previous page gave');
  }

  const criteria: SearchCriteria = {
    sourceIdentifier: buid,
    email,
    firstName: text(request, 'firstName', MAX_NAME_LENGTH),
    lastName: text(request, 'lastName', MAX_NAME_LENGTH),
    org: orgId ? { id: orgId } : orgName ? { name: orgName } : undefined,
    personType: (personType ?? undefined) as PersonType | undefined,
    roles: rolesOf(request.roles),
    includeInactive: flag(request, 'includeInactive'),
    includeSubUnits: flag(request, 'includeSubUnits'),
    pageSize,
    cursor
  };

  if (criteria.includeSubUnits && !criteria.org) {
    throw invalid('includeSubUnits goes with orgId or orgName');
  }
  if (!criteria.sourceIdentifier && !narrowsHuronSearch(criteria)) {
    throw invalid(criteria.personType
      ? 'personType alone would match most of BU: search by something else too'
      : 'Give at least one of sourceIdentifier, email, firstName, lastName, orgId, orgName or roles');
  }
  return criteria;
};
