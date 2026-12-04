/**
 * The personType parameter, and a person's type, from their title as integration-huron-person's DataMapperTitle.ts
 * sets it: `Student` is a student, `University Affiliate` an affiliate, anything else (a position title, or none) an
 * employee.
 */
import { Condition } from './HuronQuery';

export const PERSON_TYPES = ['employee', 'student', 'affiliate'] as const;
export type PersonType = typeof PERSON_TYPES[number];

/** The titles DataMapperTitle gives students and affiliates */
export const STUDENT_TITLE = 'Student';
export const AFFILIATE_TITLE = 'University Affiliate';

export const isPersonType = (value: unknown): value is PersonType => PERSON_TYPES.includes(value as PersonType);

/** A person's type, from their title (Huron compares titles case-insensitively, so this does too) */
export const personTypeOf = (title?: string | null): PersonType => {
  const normalized = title?.trim().toLowerCase();
  if (normalized === STUDENT_TITLE.toLowerCase()) {
    return 'student';
  }
  if (normalized === AFFILIATE_TITLE.toLowerCase()) {
    return 'affiliate';
  }
  return 'employee';
};

/**
 * The Huron title conditions for a person type. Huron's `neq` leaves out people with no title, so an employee search
 * misses them (a stated search limit).
 */
export const titleConditions = (personType: PersonType): Condition[] => {
  switch (personType) {
    case 'student': return [{ field: 'title', op: 'eq', value: STUDENT_TITLE }];
    case 'affiliate': return [{ field: 'title', op: 'eq', value: AFFILIATE_TITLE }];
    case 'employee': return [
      { field: 'title', op: 'neq', value: STUDENT_TITLE },
      { field: 'title', op: 'neq', value: AFFILIATE_TITLE }
    ];
  }
};
