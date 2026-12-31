/**
 * The types of person a search can ask for, and a person's type, from their title as integration-huron-person's
 * DataMapperTitle.ts sets it: `Student` is a student, `University Affiliate` an affiliate, anything else (a position
 * title, or none) an employee.
 */
import { Condition } from './HuronQuery';

export type PersonType = 'employee' | 'student' | 'affiliate';

/** The titles DataMapperTitle gives students and affiliates */
export const STUDENT_TITLE = 'Student';
export const AFFILIATE_TITLE = 'University Affiliate';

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
