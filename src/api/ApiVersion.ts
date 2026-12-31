/**
 * What a version of the API provides to the handler that serves it (src/handlers/ApiHandler.ts): its routes, each with
 * the action it needs and its answer. What every version shares (the token exchange, the JWTs, the rate limit, recording
 * the audit) is the handler's. How versioning works is in README.md, beside this file.
 */
import { AuditMasker } from '../audit/Audit';
import { AuditEntry } from '../audit/AuditStore';
import { Action } from '../authorization/Roles';
import { LambdaFunctionUrlEvent, LambdaFunctionUrlResult } from '../platform/handlers/LambdaTypes';

/** What a caller's roles let their answer hold */
export type Caller = {
  /** They may see a person's whole record (the person:full action) */
  fullRecords: boolean;
};

/** What the audit keeps of a search: its parameters, identifying values masked, and how many people it found */
export type SearchAudit = Pick<AuditEntry, 'parameters' | 'results' | 'total'>;

export type Route = {
  /** The action a caller's roles must grant */
  action: Action;
  answer(event: LambdaFunctionUrlEvent, caller: Caller): Promise<LambdaFunctionUrlResult>;
  /** For a search, which is recorded in the audit once answered, refused or not */
  audit?(event: LambdaFunctionUrlEvent, answer: LambdaFunctionUrlResult, masker: AuditMasker): SearchAudit;
};

/** Routes by path and method */
export type Routes = { [path: string]: { [method: string]: Route } };

export type ApiVersion = {
  /** The first part of its paths after /api, e.g. v1 */
  name: string;
  /** Its routes, by the rest of the path, e.g. /people/search */
  routes: Routes;
};
