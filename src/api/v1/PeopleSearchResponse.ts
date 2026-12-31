/**
 * What version 1 answers a people search with, made from what the search core found. Every field is named here, never
 * spread from the core's types, so a field added to the core reaches no client until it is added here and to the
 * specification (OpenApi.ts). A field that isn't known is left out.
 */
import { PersonType as CorePersonType } from '../../search/PersonType';
import { Display, Slim, UnitRef } from '../../search/Records';
import { SearchResult, isOnePerson } from '../../search/SearchService';

/** The person types version 1 takes and gives */
export const PERSON_TYPES = ['employee', 'student', 'affiliate'] as const;
export type PersonType = typeof PERSON_TYPES[number];

/** How version 1 shows each of the core's person types: a new one doesn't compile until it is decided here */
const PERSON_TYPE_SHOWN: Record<CorePersonType, PersonType> = { employee: 'employee', student: 'student', affiliate: 'affiliate' };

export type Unit = { id?: string; name?: string; hrn?: string };

type Names = {
  sourceIdentifier?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  email?: string;
  title?: string;
  personType: PersonType;
};

/** One person's details */
export type PersonDetails = Names & {
  organization?: Unit;
  secondaryUnit?: Unit;
  additionalUnit?: Unit;
  employer?: Unit;
  /** Huron's active flag (a CDM record has none) */
  active?: boolean;
};

/** One of several people */
export type PersonSummary = Names & { hrn?: string; organization?: Unit; active?: boolean };

export type OnePerson = {
  source: 'cdm' | 'huron';
  display: PersonDetails;
  /** The whole record, as CDM or Huron holds it: its shape is theirs, not version 1's to promise */
  person?: object;
};

export type PeoplePage = {
  people: PersonSummary[];
  /** How many people match; absent when the search was split over several Huron queries (they may overlap) */
  total?: number;
  /** For the next page; absent on the last */
  cursor?: string;
  /** More people match than a search serves */
  truncated: boolean;
};

export type PeopleSearchResponse = OnePerson | PeoplePage;

const unitOf = (unit: UnitRef | undefined): Unit | undefined => unit && { id: unit.id, name: unit.name, hrn: unit.hrn };

const detailsOf = (person: Display): PersonDetails => ({
  sourceIdentifier: person.sourceIdentifier,
  firstName: person.firstName,
  middleName: person.middleName,
  lastName: person.lastName,
  email: person.email,
  title: person.title,
  personType: PERSON_TYPE_SHOWN[person.personType],
  organization: unitOf(person.organization),
  secondaryUnit: unitOf(person.secondaryUnit),
  additionalUnit: unitOf(person.additionalUnit),
  employer: unitOf(person.employer),
  active: person.active
});

const summaryOf = (person: Slim): PersonSummary => ({
  sourceIdentifier: person.sourceIdentifier,
  hrn: person.hrn,
  firstName: person.firstName,
  middleName: person.middleName,
  lastName: person.lastName,
  email: person.email,
  title: person.title,
  personType: PERSON_TYPE_SHOWN[person.personType],
  organization: unitOf(person.organization),
  active: person.active
});

/** The answer, its unknown fields undefined, which JSON leaves out */
export const responseOf = (found: SearchResult): PeopleSearchResponse => isOnePerson(found)
  ? { source: found.source, display: detailsOf(found.display), person: found.person }
  : { people: found.people.map(summaryOf), total: found.total, cursor: found.cursor, truncated: found.truncated };
