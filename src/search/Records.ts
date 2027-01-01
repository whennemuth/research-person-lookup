/**
 * What a search response carries about a person:
 * - the display subset (one person): the fields the sync would send to Huron. From a CDM record, picked by
 *   integration-huron-person's DataMapper (as the sync maps it); from a Huron record, the same fields as Huron holds
 *   them. Units carry their BU code and name from the org table.
 * - the slim record (each of several people), asked of Huron with SLIM_FIELDS so only those fields travel.
 */
import { DataMapper, HRNREF, HuronPerson, Term } from 'integration-huron-person';
import { OrgIndex } from './Lists';
import { PersonType, personTypeOf } from './PersonType';
import { CdmRecord } from './Sources';

export type UnitRef = { id?: string; name?: string; hrn?: string };

export type Display = {
  sourceIdentifier?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  email?: string;
  title?: string;
  personType: PersonType;
  organization?: UnitRef;
  secondaryUnit?: UnitRef;
  additionalUnit?: UnitRef;
  employer?: UnitRef;
  /** Huron's active flag (a CDM record has none) */
  active?: boolean;
};

export type Slim = {
  sourceIdentifier?: string;
  hrn?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  email?: string;
  title?: string;
  personType: PersonType;
  organization?: UnitRef;
  active?: boolean;
};

/** The Huron fields a slim record is made from */
export const SLIM_FIELDS = ['hrn', 'sourceIdentifier', 'firstName', 'middleName', 'lastName', 'contactInformation', 'title',
  'organization', 'active'];

/** Drop the undefined fields, so a response carries only what is known */
const defined = <T extends object>(record: T): T =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined && value !== '')) as T;

/** A unit as a response names it: from the org table when it knows the HRN, else as the record had it */
const unitRef = (ref: HRNREF | undefined, orgs: OrgIndex): UnitRef | undefined => {
  if (!ref?.hrn) {
    return undefined;
  }
  const entry = orgs.byHrn(ref.hrn);
  return defined({ id: entry?.id, name: entry?.name ?? ref.name, hrn: ref.hrn });
};

export const slimFromHuron = (person: HuronPerson, orgs: OrgIndex): Slim => defined({
  sourceIdentifier: person.sourceIdentifier,
  hrn: person.hrn,
  firstName: person.firstName,
  middleName: person.middleName,
  lastName: person.lastName,
  email: person.contactInformation?.email,
  title: person.title,
  personType: personTypeOf(person.title),
  organization: unitRef(person.organization, orgs),
  active: person.active ?? undefined
});

export const displayFromHuron = (person: HuronPerson, orgs: OrgIndex): Display => defined({
  sourceIdentifier: person.sourceIdentifier,
  firstName: person.firstName,
  middleName: person.middleName,
  lastName: person.lastName,
  email: person.contactInformation?.email,
  title: person.title,
  personType: personTypeOf(person.title),
  organization: unitRef(person.organization, orgs),
  secondaryUnit: unitRef(person.secondaryUnit, orgs),
  additionalUnit: unitRef(person.additionalUnit, orgs),
  employer: unitRef(person.employer, orgs),
  active: person.active ?? undefined
});

/** Marks a unit the org table doesn't know, so its BU code survives the mapping */
const UNRESOLVED = 'unresolved:';

/**
 * Run fn with console output off. DataMapper logs a record it fails to map, whole, and a CDM record can hold birth date,
 * citizenship and compensation, which this service never logs. map() is synchronous, so nothing else runs while the
 * console is off.
 */
const quietly = <T>(fn: () => T): T => {
  const { log, info, warn, error } = console;
  console.log = console.info = console.warn = console.error = () => undefined;
  try {
    return fn();
  } finally {
    Object.assign(console, { log, info, warn, error });
  }
};

export type CdmMapperParams = {
  /** The current academic terms (DataMapper's OrgMapper uses them to place students) */
  currentTerms: Term[];
  /** The identity provider names DataMapper builds user IDs with (the config's dataSource.idpName and idpDomain) */
  idpName: string;
  idpDomain?: string;
};

/** The display subset of a CDM record, as the sync would map it */
export class CdmDisplayMapper {
  constructor(private readonly params: CdmMapperParams) {}

  display(record: CdmRecord, orgs: OrgIndex): Display {
    let failure: string | undefined;
    const mapper = new DataMapper({
      ...this.params,
      errorEventProcessor: {
        process: async (error: unknown) => {
          failure = error instanceof Error ? error.message : 'unknown error';
        }
      },
      orgHrn: (sourceOrgId: string) => sourceOrgId ? orgs.byId(sourceOrgId)?.hrn ?? `${UNRESOLVED}${sourceOrgId}` : undefined
    });
    const mapped = quietly(() => mapper.map([record]));
    if (failure !== undefined) {
      console.error(`The CDM record of ${record.personid} could not be mapped: ${failure}`);
    }
    const fields: Record<string, any> = Object.assign({}, ...(mapped.fieldSets[0]?.fieldValues ?? []));
    const unit = (ref?: HRNREF): UnitRef | undefined => {
      if (!ref?.hrn) {
        return undefined;
      }
      return ref.hrn.startsWith(UNRESOLVED) ? { id: ref.hrn.slice(UNRESOLVED.length) } : unitRef(ref, orgs);
    };
    return defined({
      sourceIdentifier: fields.sourceIdentifier ?? record.personid,
      firstName: fields.firstName,
      middleName: fields.middleName,
      lastName: fields.lastName,
      email: fields.contactInformation?.email,
      title: fields.title,
      personType: personTypeOf(fields.title),
      organization: unit(fields.organization),
      secondaryUnit: unit(fields.secondaryUnit),
      additionalUnit: unit(fields.additionalUnit),
      employer: unit(fields.employer)
    });
  }
}
