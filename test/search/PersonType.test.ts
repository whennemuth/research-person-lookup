import { personTypeOf, titleConditions } from '../../src/search/PersonType';

describe('person types', () => {
  it('takes a type from the title as DataMapperTitle sets it', () => {
    expect(personTypeOf('Student')).toBe('student');
    expect(personTypeOf('student ')).toBe('student');
    expect(personTypeOf('University Affiliate')).toBe('affiliate');
    expect(personTypeOf('Lecturer')).toBe('employee');
    expect(personTypeOf(undefined)).toBe('employee');
  });

  it('searches employees as every title but the student and affiliate ones', () => {
    expect(titleConditions('employee')).toEqual([
      { field: 'title', op: 'neq', value: 'Student' }, { field: 'title', op: 'neq', value: 'University Affiliate' }
    ]);
    expect(titleConditions('affiliate')).toEqual([{ field: 'title', op: 'eq', value: 'University Affiliate' }]);
  });
});
