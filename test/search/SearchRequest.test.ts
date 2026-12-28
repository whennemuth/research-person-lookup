import { personTypeOf, titleConditions } from '../../src/search/PersonType';
import { DEFAULT_PAGE_SIZE, MAX_ROLES, parseSearchRequest } from '../../src/search/SearchRequest';
import { SearchError } from '../../src/search/SearchError';

const refused = (body: unknown, message: RegExp) => {
  let error: unknown;
  try {
    parseSearchRequest(body);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(SearchError);
  expect((error as SearchError).status).toBe(400);
  expect((error as SearchError).message).toMatch(message);
};

describe('search parameters', () => {
  it('normalizes a search: trimmed values, an upper-case BUID, defaults', () => {
    expect(parseSearchRequest({ personid: ' u90000001 ', lastName: ' Bunny ', roles: 'pi', email: '' })).toEqual({
      sourceIdentifier: 'U90000001', lastName: 'Bunny', roles: ['pi'], includeInactive: false, includeSubUnits: false,
      pageSize: DEFAULT_PAGE_SIZE, email: undefined, firstName: undefined, org: undefined, personType: undefined, cursor: undefined
    });
    expect(parseSearchRequest({ orgName: 'Wabbit Studies', includeSubUnits: true, roles: ['a', 'a', ' b '] }))
      .toMatchObject({ org: { name: 'Wabbit Studies' }, includeSubUnits: true, roles: ['a', 'b'] });
  });

  it('refuses unknown parameters and malformed values, naming the parameter but never the value', () => {
    refused({ lastname: 'Bunny' }, /Unknown parameter\(s\): lastname/);
    refused({ sourceIdentifier: 'B12345678' }, /sourceIdentifier.* must be U and eight digits/);
    refused({ sourceIdentifier: 'U90000001', personid: 'U90000002' }, /same parameter/);
    refused({ email: 'bugs at acme' }, /whole email address/);
    refused({ lastName: 7 }, /lastName must be a string/);
    refused({ lastName: 'x'.repeat(101) }, /longer than 100/);
    refused({ orgId: '1', orgName: 'Acme' }, /not both/);
    refused({ lastName: 'Bunny', personType: 'faculty' }, /personType must be one of/);
    refused({ lastName: 'Bunny', pageSize: 500 }, /pageSize/);
    refused({ lastName: 'Bunny', includeInactive: 'yes' }, /true or false/);
    refused({ roles: Array.from({ length: MAX_ROLES + 1 }, (_, i) => `role${i}`) }, /at most 5 roles/);
    refused({ lastName: 'Bunny', includeSubUnits: true }, /goes with orgId or orgName/);
    refused('lastName=Bunny', /JSON object/);
    refused([{ lastName: 'Bunny' }], /JSON object/);
    try {
      parseSearchRequest({ email: 'secret value' });
    } catch (error) {
      expect((error as Error).message).not.toContain('secret value');
    }
  });

  it('refuses a search with nothing to search by, or personType alone (most of BU)', () => {
    refused({}, /at least one of/);
    refused({ includeInactive: true }, /at least one of/);
    refused({ personType: 'student' }, /personType alone/);
    expect(parseSearchRequest({ personType: 'student', sourceIdentifier: 'U90000001' }).personType).toBe('student');
  });
});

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
