/**
 * Version 1's people search: its request parsed into the search core's criteria, the core asked, and what it found
 * worded as version 1 answers. The page's own search (`POST /api/search`, src/handlers/UiHandler.ts) uses it too.
 */
import { AuditMasker, AuditedParameters, auditedParameters } from '../../audit/Audit';
import { bodyOf, describe, json } from '../../handlers/Responses';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../../platform/handlers/LambdaTypes';
import { SearchProblem } from '../../search/SearchProblem';
import { SearchService } from '../../search/SearchService';
import { ServiceProvider } from '../../services/ServiceProvider';
import { Caller, SearchAudit } from '../ApiVersion';
import { Refusal, invalid, refusalOf } from './Errors';
import { PeopleSearchRequest, parsePeopleSearchRequest } from './PeopleSearchRequest';
import { PeopleSearchResponse, responseOf } from './PeopleSearchResponse';

/** The most people a search serves, page after page: past it, narrow the search */
export const SEARCH_CEILING = 2000;

/** Search with a request body (unchecked), or throw a Refusal */
export const searchPeople = async (service: SearchService, body: unknown, caller: Caller): Promise<PeopleSearchResponse> => {
  try {
    return responseOf(await service.search(parsePeopleSearchRequest(body), { fullRecords: caller.fullRecords, ceiling: SEARCH_CEILING }));
  } catch (error) {
    throw error instanceof SearchProblem ? refusalOf(error.problem) : error;
  }
};

/** The search route's answer. An error logged here names nothing searched for: the requests to CDM and Huron do */
export const answerPeopleSearch = async (event: LambdaFunctionUrlEvent, caller: Caller): Promise<LambdaFunctionUrlResult> => {
  let body: unknown;
  try {
    body = JSON.parse(bodyOf(event) || '{}');
  } catch {
    const refusal = invalid('The search must be a JSON object of parameters');
    return json(refusal.status, refusal.toBody());
  }
  try {
    return json(200, await searchPeople(await ServiceProvider.getSearchService(), body, caller));
  } catch (error) {
    if (error instanceof Refusal) {
      return json(error.status, error.toBody());
    }
    console.error(`Search failed: ${describe(error)}`);
    return json(500, { error: 'SEARCH_FAILED', message: 'The search failed' });
  }
};

/**
 * What the audit keeps of each parameter. A new parameter doesn't compile until it is decided whether its value
 * identifies a person (`mask`): such a value must never reach the audit trail.
 */
const AUDITED: AuditedParameters<PeopleSearchRequest> = {
  sourceIdentifier: { mask: 'sourceIdentifier' },
  personid: { mask: 'sourceIdentifier' },
  email: { mask: 'email' },
  firstName: { mask: 'firstName' },
  lastName: { mask: 'lastName' },
  orgId: 'keep',
  orgName: 'keep',
  personType: 'keep',
  roles: 'keep',
  includeInactive: 'keep',
  includeSubUnits: 'keep',
  pageSize: 'keep',
  cursor: 'given'
};

const parsed = (text: string | undefined): any => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
};

/** What the audit keeps of a search: its parameters, and how many people its answer gave */
export const auditPeopleSearch = (event: LambdaFunctionUrlEvent, answer: LambdaFunctionUrlResult, masker: AuditMasker): SearchAudit => ({
  parameters: auditedParameters(parsed(bodyOf(event)), AUDITED, masker),
  ...countsOf(answer)
});

const countsOf = ({ statusCode, body }: LambdaFunctionUrlResult): Pick<SearchAudit, 'results' | 'total'> => {
  const answered = statusCode === 200 ? parsed(body) : undefined;
  if (answered?.display) {
    return { results: 1 };
  }
  if (Array.isArray(answered?.people)) {
    return { results: answered.people.length, ...(typeof answered.total === 'number' && { total: answered.total }) };
  }
  return {};
};
