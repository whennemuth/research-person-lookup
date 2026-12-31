/**
 * Holds version 1's specification (src/api/v1/OpenApi.ts) to the code. The types already hold its fields, limits and most
 * error codes; that real answers fit its schemas is tested in test/LocalServer.test.ts.
 */
import Ajv from 'ajv';
import * as fs from 'fs';
import OpenAPISchemaValidator from 'openapi-schema-validator';
import * as path from 'path';
import { openApiDocument } from '../../../src/api/v1/OpenApi';
import {
  MAX_EMAIL_LENGTH, MAX_NAME_LENGTH, MAX_ORG_NAME_LENGTH, MAX_PAGE_SIZE, MAX_ROLES, SEARCH_PARAMETERS, parsePeopleSearchRequest
} from '../../../src/api/v1/PeopleSearchRequest';
import { V1 } from '../../../src/api/v1/V1';
import { TOKEN_PATH } from '../../../src/api/Versions';

const spec = openApiDocument('https://api.example.edu') as any;
const SRC = path.join(__dirname, '..', '..', '..', 'src');
const TOKEN_ROUTE = '/api/v1/token/{userId}';

describe('the API\'s specification', () => {
  it('is a valid OpenAPI 3.0 document, with or without the API\'s URL', () => {
    const validator = new OpenAPISchemaValidator({ version: 3 });
    expect(validator.validate(spec).errors).toEqual([]);
    expect(validator.validate(openApiDocument() as any).errors).toEqual([]);
    expect(spec.servers[0].url).toBe('https://api.example.edu');
  });

  it('refers only to schemas it has, and uses every one', () => {
    const used = new Set([...JSON.stringify(spec).matchAll(/#\/components\/schemas\/(\w+)/g)].map(match => match[1]));
    expect([...used].sort()).toEqual(Object.keys(spec.components.schemas).sort());
  });

  it('describes every route version 1 serves, and no other', () => {
    const described = Object.entries(spec.paths).map(([route, methods]) => `${route} ${Object.keys(methods as object).map(method => method.toUpperCase()).sort()}`);
    const served = Object.entries(V1.routes).map(([route, methods]) => `/api/v1${route} ${Object.keys(methods).sort()}`);
    expect(described.sort()).toEqual([...served, `${TOKEN_ROUTE} GET`].sort());
    expect(TOKEN_ROUTE.replace('{userId}', 'porky')).toMatch(TOKEN_PATH);
  });

  it('names the search\'s parameters, and no other', () => {
    expect(Object.keys(spec.components.schemas.SearchRequest.properties).sort()).toEqual([...SEARCH_PARAMETERS].sort());
  });

  /** Searches the code and the specification must agree on */
  const long = (length: number): string => 'x'.repeat(length);
  const email = (length: number): string => `${long(length - '@bu.edu'.length)}@bu.edu`;
  const SEARCHES: [string, unknown, boolean][] = [
    ['a BUID', { sourceIdentifier: 'U12345678' }, true],
    ['a BUID in lower case, by its other name', { personid: 'u12345678' }, true],
    ['a short BUID', { sourceIdentifier: 'U1234567' }, false],
    ['a BUID and more', { sourceIdentifier: 'U123456789' }, false],
    ['an email', { email: 'bugs@bu.edu' }, true],
    ['part of an email', { email: 'bugs' }, false],
    ['the longest email', { email: email(MAX_EMAIL_LENGTH) }, true],
    ['a longer email', { email: email(MAX_EMAIL_LENGTH + 1) }, false],
    ['the longest names', { firstName: long(MAX_NAME_LENGTH), lastName: long(MAX_NAME_LENGTH) }, true],
    ['a longer first name', { firstName: long(MAX_NAME_LENGTH + 1) }, false],
    ['a longer last name', { lastName: long(MAX_NAME_LENGTH + 1) }, false],
    ['a last name that isn\'t text', { lastName: 7 }, false],
    ['the longest unit code', { orgId: long(MAX_NAME_LENGTH) }, true],
    ['a longer unit code', { orgId: long(MAX_NAME_LENGTH + 1) }, false],
    ['the longest unit name', { orgName: long(MAX_ORG_NAME_LENGTH) }, true],
    ['a longer unit name', { orgName: long(MAX_ORG_NAME_LENGTH + 1) }, false],
    ['a person type', { lastName: 'Duck', personType: 'student' }, true],
    ['an unknown person type', { lastName: 'Duck', personType: 'wizard' }, false],
    ['one role', { roles: 'Principal Investigator' }, true],
    ['the most roles', { roles: Array.from({ length: MAX_ROLES }, (_, i) => `role ${i}`) }, true],
    ['too many roles', { roles: Array.from({ length: MAX_ROLES + 1 }, (_, i) => `role ${i}`) }, false],
    ['a role that isn\'t text', { roles: [7] }, false],
    ['the flags', { orgId: '1', includeSubUnits: true, includeInactive: true }, true],
    ['a flag that isn\'t true or false', { lastName: 'Duck', includeInactive: 'yes' }, false],
    ['the smallest page', { lastName: 'Duck', pageSize: 1 }, true],
    ['the largest page', { lastName: 'Duck', pageSize: MAX_PAGE_SIZE }, true],
    ['an empty page', { lastName: 'Duck', pageSize: 0 }, false],
    ['a larger page', { lastName: 'Duck', pageSize: MAX_PAGE_SIZE + 1 }, false],
    ['part of a person a page', { lastName: 'Duck', pageSize: 1.5 }, false],
    ['a cursor', { lastName: 'Duck', cursor: 'eyJm' }, true],
    ['an empty cursor', { lastName: 'Duck', cursor: '' }, false],
    ['an unknown parameter', { lastName: 'Duck', shoeSize: 9 }, false],
    ['a list, not an object', [], false]
  ];
  const fits = new Ajv({ strict: false }).compile(spec.components.schemas.SearchRequest);

  it.each(SEARCHES)('agrees with the code on a search with %s', (_, body, accepted) => {
    const taken = (): boolean => {
      try {
        parsePeopleSearchRequest(body);
        return true;
      } catch {
        return false;
      }
    };
    expect({ code: taken(), specification: fits(body) }).toEqual({ code: accepted, specification: accepted });
  });

  it('gives example searches the code takes', () => {
    const { examples } = spec.paths['/api/v1/people/search'].post.requestBody.content['application/json'];
    for (const { value } of Object.values(examples) as { value: unknown }[]) {
      expect(() => parsePeopleSearchRequest(value)).not.toThrow();
      expect(fits(value)).toBe(true);
    }
  });

  it('names every error code the API\'s handler and version 1\'s own answers give', () => {
    const source = ['handlers/ApiHandler.ts', ...fs.readdirSync(path.join(SRC, 'api', 'v1')).map(file => `api/v1/${file}`)]
      .filter(file => !file.endsWith('OpenApi.ts'))
      .map(file => fs.readFileSync(path.join(SRC, file), 'utf8')).join('\n');
    const given = [...new Set([...source.matchAll(/(?:error: |unauthorized\()'([A-Z_]+)'/g)].map(match => match[1]))];
    expect(given).toEqual(expect.arrayContaining(['NO_TOKEN', 'INVALID_JWT', 'RATE_LIMITED', 'SEARCH_FAILED', 'LISTS_UNAVAILABLE']));
    const document = JSON.stringify(spec);
    expect(given.filter(code => !document.includes(code))).toEqual([]);
  });
});
