/**
 * What the audit records of a request, and the recording itself, which never fails a request.
 *
 * A search's parameters are recorded with the values that identify a person (BUID, email, first and last name)
 * replaced by a keyed hash (HMAC-SHA-256, the key in the service's secret): the same value always masks the same, so
 * repeated searches for one person can be counted and spotted, but the value can't be read back without the key. Units,
 * roles, person type and flags are kept as given; a cursor only as `(given)`, since it holds a hash of the search.
 * An unknown parameter is kept by name only, its value never.
 */
import { createHmac } from 'crypto';
import { SEARCH_PARAMETERS } from '../search/SearchRequest';
import { AuditEntry, AuditStore, AuditValue } from './AuditStore';

/** The parameters whose values identify a person: recorded masked */
export const MASKED_PARAMETERS = ['sourceIdentifier', 'personid', 'email', 'firstName', 'lastName'];
export const MASK_PREFIX = 'hmac:';

/** The longest text kept for a parameter, a detail or a target */
const MAX_TEXT = 200;
/** The most parameters, or list items, kept */
const MAX_ITEMS = 20;

const clip = (value: string): string => value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;

/** Masks identifying values with a keyed hash */
export class AuditMasker {
  constructor(private readonly key: string | Buffer) {
    if (!key || key.length < 16) {
      throw new Error('The audit\'s HMAC key must be at least 16 characters');
    }
  }

  /**
   * The value's mask, after the same normalization the search gives it (trimmed, case folded), so "Smith" and
   * " smith" mask the same: a BUID in upper case, everything else in lower
   */
  mask(name: string, value: string): string {
    const normalized = value.trim().replace(/\s+/g, ' ');
    const folded = name === 'sourceIdentifier' || name === 'personid' ? normalized.toUpperCase() : normalized.toLowerCase();
    // The parameter's name is hashed too, so a first name and a last name of the same spelling mask apart
    const field = name === 'personid' ? 'sourceIdentifier' : name;
    return MASK_PREFIX + createHmac('sha256', this.key).update(`${field}\u0000${folded}`).digest('base64url').slice(0, 22);
  }
}

/** A search body's parameters as the audit keeps them: identifying values masked, the rest as given and clipped */
export const auditedParameters = (body: unknown, masker: AuditMasker): Record<string, AuditValue> | undefined => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  const parameters: Record<string, AuditValue> = {};
  for (const [name, value] of Object.entries(body as Record<string, unknown>).slice(0, MAX_ITEMS)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (!SEARCH_PARAMETERS.includes(name as any)) {
      parameters[clip(name)] = '(unknown parameter)';
    } else if (MASKED_PARAMETERS.includes(name)) {
      parameters[name] = typeof value === 'string' ? masker.mask(name, value) : '(not a string)';
    } else if (name === 'cursor') {
      parameters[name] = '(given)';
    } else if (Array.isArray(value)) {
      parameters[name] = value.slice(0, MAX_ITEMS).map(item => clip(`${item}`));
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      parameters[name] = value;
    } else {
      parameters[name] = typeof value === 'string' ? clip(value) : '(not a string)';
    }
  }
  return parameters;
};

/** How many people an answered search gave, from its response body */
export const searchCounts = (statusCode: number, responseBody: string | undefined): Pick<AuditEntry, 'results' | 'total'> => {
  if (statusCode !== 200 || !responseBody) {
    return {};
  }
  try {
    const answer = JSON.parse(responseBody);
    if (answer?.display) {
      return { results: 1 };
    }
    if (Array.isArray(answer?.people)) {
      return { results: answer.people.length, ...(typeof answer.total === 'number' && { total: answer.total }) };
    }
  } catch {
    // Not JSON: no counts
  }
  return {};
};

/** A refusal's or failure's error code, from its JSON body */
export const errorCodeOf = (responseBody: string | undefined): string | undefined => {
  try {
    const code = JSON.parse(responseBody ?? '')?.error;
    return typeof code === 'string' ? clip(code) : undefined;
  } catch {
    return undefined;
  }
};

export const outcomeOf = (status: number): AuditEntry['outcome'] =>
  status >= 500 ? 'FAILED' : status >= 400 ? 'REFUSED' : 'SUCCEEDED';

/** Record an entry; a failure to is logged (naming no value) and never fails the request */
export const record = async (store: AuditStore, entry: Omit<AuditEntry, 'outcome'>): Promise<void> => {
  const full: AuditEntry = {
    ...entry,
    outcome: outcomeOf(entry.status),
    ...(entry.detail !== undefined && { detail: clip(entry.detail) }),
    ...(entry.target !== undefined && { target: clip(entry.target) })
  };
  try {
    await store.append(full);
  } catch (error) {
    console.error(`Couldn't record a ${entry.event} by ${entry.actor} in the audit trail: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
};
