import { auditPeopleSearch } from '../../../src/api/v1/PeopleSearch';
import { SEARCH_PARAMETERS } from '../../../src/api/v1/PeopleSearchRequest';
import { AuditMasker } from '../../../src/audit/Audit';
import { LambdaFunctionUrlEvent } from '../../../src/platform/handlers/LambdaTypes';

const masker = new AuditMasker('a key of at least sixteen characters');
const audited = (body: string, statusCode = 400, answer: unknown = { error: 'INVALID_SEARCH' }) =>
  auditPeopleSearch({ body } as LambdaFunctionUrlEvent, { statusCode, body: JSON.stringify(answer) }, masker);

describe('what the audit keeps of a version 1 search', () => {
  // Masks in the trail are compared with later ones, so the same person must go on masking the same: never save these again
  it('masks each value that identifies a person as it always has', () => {
    const body = {
      sourceIdentifier: ' u90000001 ', personid: 'U90000001', email: 'Bugs@BU.edu', firstName: 'Bugs', lastName: ' bunny ',
      orgId: '10000011', orgName: 'Acme', personType: 'student', roles: ['pi', 3], includeInactive: true, includeSubUnits: false,
      pageSize: 5, cursor: 'abc', constructor: 'x', shoeSize: 9
    };
    expect(audited(JSON.stringify(body)).parameters).toEqual({
      sourceIdentifier: 'hmac:3GHNeQvQCNORCfUGaeizD7', personid: 'hmac:3GHNeQvQCNORCfUGaeizD7',
      email: 'hmac:wUOZHfVkiIwhraaM5Nlqzr', firstName: 'hmac:AxtdRp8tObRaIcmZIETLwI', lastName: 'hmac:29fYeOow_T19DzOscwrjk0',
      orgId: '10000011', orgName: 'Acme', personType: 'student', roles: ['pi', '3'], includeInactive: true, includeSubUnits: false,
      pageSize: 5, cursor: '(given)', constructor: '(unknown parameter)', shoeSize: '(unknown parameter)'
    });
    expect(Object.keys(body)).toEqual(expect.arrayContaining(SEARCH_PARAMETERS));
  });

  it('keeps no parameters of a body that isn\'t a JSON object', () => {
    expect(audited('lastName=Bunny').parameters).toBeUndefined();
    expect(audited('').parameters).toBeUndefined();
  });

  it('counts the people an answer gave', () => {
    const counts = (statusCode: number, answer: unknown) => {
      const { parameters, ...rest } = audited('{}', statusCode, answer);
      return rest;
    };
    expect(counts(200, { display: {}, source: 'cdm' })).toEqual({ results: 1 });
    expect(counts(200, { people: [{}, {}], total: 9, truncated: false })).toEqual({ results: 2, total: 9 });
    expect(counts(200, { people: [] })).toEqual({ results: 0 });
    expect(counts(400, { error: 'INVALID_SEARCH' })).toEqual({});
  });
});
