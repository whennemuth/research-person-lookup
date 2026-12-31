import { Refusal } from '../../../src/api/v1/Errors';
import { DEFAULT_PAGE_SIZE, MAX_ROLES, parsePeopleSearchRequest } from '../../../src/api/v1/PeopleSearchRequest';

const refused = (body: unknown, message: RegExp) => {
  let error: unknown;
  try {
    parsePeopleSearchRequest(body);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(Refusal);
  expect((error as Refusal)).toMatchObject({ status: 400, code: 'INVALID_SEARCH' });
  expect((error as Refusal).message).toMatch(message);
};

describe('version 1\'s search parameters', () => {
  it('normalizes a search: trimmed values, an upper-case BUID, defaults', () => {
    expect(parsePeopleSearchRequest({ personid: ' u90000001 ', lastName: ' Bunny ', roles: 'pi', email: '' })).toEqual({
      sourceIdentifier: 'U90000001', lastName: 'Bunny', roles: ['pi'], includeInactive: false, includeSubUnits: false,
      pageSize: DEFAULT_PAGE_SIZE, email: undefined, firstName: undefined, org: undefined, personType: undefined, cursor: undefined
    });
    expect(parsePeopleSearchRequest({ orgName: 'Wabbit Studies', includeSubUnits: true, roles: ['a', 'a', ' b '] }))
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
      parsePeopleSearchRequest({ email: 'secret value' });
    } catch (error) {
      expect((error as Error).message).not.toContain('secret value');
    }
  });

  it('refuses a search with nothing to search by, or personType alone (most of BU)', () => {
    refused({}, /at least one of/);
    refused({ includeInactive: true }, /at least one of/);
    refused({ personType: 'student' }, /personType alone/);
    expect(parsePeopleSearchRequest({ personType: 'student', sourceIdentifier: 'U90000001' }).personType).toBe('student');
  });
});
