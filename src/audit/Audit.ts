/**
 * What the audit records of a request, and the recording itself, which never fails a request.
 *
 * A search's parameters are recorded with the values that identify a person (BUID, email, first and last name)
 * replaced by a keyed hash (HMAC-SHA-256, the key in the service's secret): the same value always masks the same, so
 * repeated searches for one person can be counted and spotted, but the value can't be read back without the key. Units,
 * roles, person type and flags are kept as given; a cursor only as `(given)`, since it holds a hash of the search.
 * An unknown parameter is kept by name only, its value never. Which parameters there are, and which identify a person,
 * is for the version of the API that takes them to say (AuditedParameters).
 */
import { createHmac } from 'crypto';
import { AuditEntry, AuditStore, AuditValue } from './AuditStore';

/**
 * What identifies a person. A mask is made with this name, not the parameter's, so masks of one person match whatever a
 * version of the API calls the parameter. Never rename one: the masks already in the trail could no longer be compared.
 */
export type MaskedFact = 'sourceIdentifier' | 'email' | 'firstName' | 'lastName';

/** What is kept of a parameter: its value, only that it was given, or its value masked, as it identifies a person */
export type Audited = 'keep' | 'given' | { mask: MaskedFact };

/** What is kept of each parameter of a request */
export type AuditedParameters<Request> = { [name in keyof Request]-?: Audited };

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
  mask(fact: MaskedFact, value: string): string {
    const normalized = value.trim().replace(/\s+/g, ' ');
    const folded = fact === 'sourceIdentifier' ? normalized.toUpperCase() : normalized.toLowerCase();
    // What it is, is hashed too, so a first name and a last name of the same spelling mask apart
    return MASK_PREFIX + createHmac('sha256', this.key).update(`${fact}\u0000${folded}`).digest('base64url').slice(0, 22);
  }
}

/** A search body's parameters as the audit keeps them: identifying values masked, the rest as given and clipped */
export const auditedParameters = (
  body: unknown, audited: Record<string, Audited>, masker: AuditMasker
): Record<string, AuditValue> | undefined => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  const parameters: Record<string, AuditValue> = {};
  for (const [name, value] of Object.entries(body as Record<string, unknown>).slice(0, MAX_ITEMS)) {
    if (value === undefined || value === null) {
      continue;
    }
    const kept = Object.hasOwn(audited, name) ? audited[name] : undefined;
    if (!kept) {
      parameters[clip(name)] = '(unknown parameter)';
    } else if (typeof kept === 'object') {
      parameters[name] = typeof value === 'string' ? masker.mask(kept.mask, value) : '(not a string)';
    } else if (kept === 'given') {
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
