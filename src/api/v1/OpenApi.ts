/**
 * Version 1's specification, as an OpenAPI 3.0 document: shown on the page's API tab with Swagger UI, and downloaded from
 * there (`GET /api/openapi.json`, src/handlers/UiHandler.ts). It is the reference for the API's routes, parameters,
 * answers and errors; docs/API.md explains what a specification doesn't (getting access, which system is asked).
 *
 * Written in code, not JSON, so it can't drift far from the API: the limits and person types are the code's own, each
 * schema's properties are keyed by the type it describes (a field added to or removed from the type fails the build),
 * and so are the error codes. test/api/v1/OpenApi.test.ts holds the rest to the code: the routes and methods, which
 * searches are accepted, and that real answers fit the schemas. A new route needs a path here. When it changes,
 * DOCUMENT_VERSION must be raised (test/api/v1/Released.test.ts): which part, ../README.md says.
 */
import { DEFAULT_JWT_LIFETIME_MINUTES, ExchangeErrorCode } from '../Exchange';
import { DEFAULT_REQUESTS_PER_MINUTE } from '../RateLimit';
import { SearchErrorCode } from './Errors';
import { SEARCH_CEILING } from './PeopleSearch';
import {
  DEFAULT_PAGE_SIZE, MAX_EMAIL_LENGTH, MAX_NAME_LENGTH, MAX_ORG_NAME_LENGTH, MAX_PAGE_SIZE, MAX_ROLES, PeopleSearchRequest
} from './PeopleSearchRequest';
import { OnePerson, PERSON_TYPES, PeoplePage, PersonDetails, PersonSummary, Unit } from './PeopleSearchResponse';
import { RoleEntry, UnitEntry } from './Picklists';

/** The API's version, as its paths have it (/api/v1), and the document's: raise the document's when the API changes */
export const DOCUMENT_VERSION = '1.0.2';

type Schema = Record<string, unknown>;
/** A schema for every field of T, and no other */
type SchemaOf<T> = Record<keyof Required<T>, Schema>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const text = (description: string, example?: string): Schema => ({ type: 'string', description, ...(example && { example }) });

const UNIT: SchemaOf<Unit> = {
  id: text('The unit\'s BU code', '10000011'),
  name: text('The unit\'s name', 'Department of Slapstick'),
  hrn: text('Huron\'s name for the unit', 'hrn:hrs:orgs:10000011')
};

const PERSON_TYPE: Schema = {
  type: 'string', enum: [...PERSON_TYPES],
  description: 'From the person\'s title: `Student` is a student, `University Affiliate` an affiliate, anything else (or no title) an employee'
};

const NAMES = {
  sourceIdentifier: text('The person\'s BUID', 'U90000001'),
  firstName: text('First name', 'Bugs'),
  middleName: text('Middle name'),
  lastName: text('Last name', 'Bunny'),
  email: text('Email address', 'bugs.bunny@acme.example'),
  title: text('Title', 'Professor of Slapstick'),
  personType: PERSON_TYPE
};

const DISPLAY: SchemaOf<PersonDetails> = {
  ...NAMES,
  organization: { ...ref('Unit') },
  secondaryUnit: { ...ref('Unit') },
  additionalUnit: { ...ref('Unit') },
  employer: { ...ref('Unit') },
  active: { type: 'boolean', description: 'Huron\'s active flag. Absent when the person was found in CDM, which has none' }
};

const SLIM: SchemaOf<PersonSummary> = {
  ...NAMES,
  hrn: text('Huron\'s name for the person', 'hrn:hrs:persons:bugs'),
  organization: { ...ref('Unit') },
  active: { type: 'boolean', description: 'Huron\'s active flag' }
};

const ONE_PERSON: SchemaOf<OnePerson> = {
  source: { type: 'string', enum: ['cdm', 'huron'] satisfies OnePerson['source'][], description: 'Where the person was found: the BU source (CDM), or Huron' },
  display: ref('PersonDetails'),
  person: {
    type: 'object', additionalProperties: true,
    description: 'The whole record, as CDM or Huron holds it (`source` says which, and their shapes differ). Only for an `ApiUser` or `Admin`'
  }
};

const PEOPLE: SchemaOf<PeoplePage> = {
  people: { type: 'array', items: ref('PersonSummary') },
  total: {
    type: 'integer', minimum: 0,
    description: 'How many people match. Absent when the search was split into several Huron queries (a unit with several roles, or many sub-units), whose results may overlap'
  },
  cursor: text('Send it back, with the same parameters, for the next page. Absent on the last page'),
  truncated: { type: 'boolean', description: `Whether more people match than the ${SEARCH_CEILING.toLocaleString('en-US')} a search serves: narrow the search for the rest` }
};

const ORG: SchemaOf<UnitEntry> = {
  id: text('The unit\'s BU code: a search\'s `orgId`', '10000011'),
  hrn: text('Huron\'s name for the unit', 'hrn:hrs:orgs:10000011'),
  name: text('The unit\'s name: a search\'s `orgName`', 'Department of Slapstick'),
  parentHrn: text('The `hrn` of the unit above it. Absent at the top'),
  active: { type: 'boolean', description: 'Huron\'s active flag' }
};

const ROLE: SchemaOf<RoleEntry> = {
  hrn: text('Huron\'s name for the role', 'hrn:hrs:lists:roles/pi'),
  name: text('The role\'s name: a search\'s `roles` take this or the `hrn`', 'Principal Investigator'),
  description: text('What the role is')
};

/** The search's parameters, as parsePeopleSearchRequest() (PeopleSearchRequest.ts) checks them */
const SEARCH: SchemaOf<PeopleSearchRequest> = {
  sourceIdentifier: { type: 'string', pattern: '^[Uu]\\d{8}$', description: 'A BUID: `U` and eight digits', example: 'U90000001' },
  personid: { type: 'string', pattern: '^[Uu]\\d{8}$', description: 'Another name for `sourceIdentifier`: give one of them' },
  email: { type: 'string', maxLength: MAX_EMAIL_LENGTH, pattern: '^[^\\s@]+@[^\\s@]+$', description: 'A whole email address', example: 'bugs.bunny@acme.example' },
  firstName: { type: 'string', maxLength: MAX_NAME_LENGTH, description: 'A whole first name (case doesn\'t matter)' },
  lastName: { type: 'string', maxLength: MAX_NAME_LENGTH, description: 'A whole last name (case doesn\'t matter)', example: 'Bunny' },
  orgId: { type: 'string', maxLength: MAX_NAME_LENGTH, description: 'A unit, by its BU code. Matches a person\'s primary, secondary or additional unit', example: '10000011' },
  orgName: { type: 'string', maxLength: MAX_ORG_NAME_LENGTH, description: 'A unit, by its whole name, as `GET /api/v1/orgs` lists it. Give `orgId` or `orgName`, not both' },
  personType: { type: 'string', enum: [...PERSON_TYPES], description: 'Refused alone: it would match most of BU. `employee` misses the few people Huron holds no title for' },
  roles: {
    description: `Huron roles, by name or \`hrn\`, as \`GET /api/v1/roles\` lists them: people holding **any** of them. One, or a list of up to ${MAX_ROLES}`,
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, maxItems: MAX_ROLES }],
    example: ['Principal Investigator']
  },
  includeInactive: { type: 'boolean', default: false, description: 'Also people Huron marks inactive' },
  includeSubUnits: { type: 'boolean', default: false, description: 'Also people whose primary unit is below the unit given: goes with `orgId` or `orgName`' },
  pageSize: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE, description: 'People a page' },
  cursor: { type: 'string', minLength: 1, description: 'The previous page\'s `cursor`, with the same parameters, for the next page' }
};

const EXCHANGE_ERRORS: Record<ExchangeErrorCode, string> = {
  INVALID_TOKEN: 'the API token is malformed, unknown or wrong. No more is said',
  TOKEN_REVOKED: 'the token was revoked',
  TOKEN_EXPIRED: 'the token is past its expiry',
  WRONG_USER: 'the path names someone other than the token\'s owner',
  NO_API_ROLE: 'the owner no longer holds a role that issues API tokens. Their tokens work again if it is given back'
};

const SEARCH_ERRORS: Record<Exclude<SearchErrorCode, 'SOURCE_ERROR'>, string> = {
  INVALID_SEARCH: 'a parameter is malformed or unknown, or the combination isn\'t allowed (nothing given, `personType` alone, `orgId` with `orgName`)',
  UNKNOWN_ORG: 'the unit isn\'t in the list',
  AMBIGUOUS_ORG: '`orgName` names several units: give `orgId`',
  UNKNOWN_ROLE: 'a role isn\'t in the list',
  TOO_BROAD: 'the search would take too many Huron queries: give fewer roles, or a smaller unit',
  BAD_CURSOR: 'the cursor is malformed, or came from a search with other parameters'
};

/** A refusal or failure: its codes, each with what it means */
const refusal = (description: string, codes: Record<string, string>, headers?: Schema, more: Record<string, Schema> = {}): Schema => ({
  description: `${description}\n\n${Object.entries(codes).map(([code, meaning]) => `- \`${code}\`: ${meaning}`).join('\n')}`,
  ...(headers && { headers }),
  content: {
    'application/json': {
      schema: { allOf: [ref('Error'), { type: 'object', properties: { error: { type: 'string', enum: Object.keys(codes) }, ...more } }] }
    }
  }
});

const RATE_LIMITED = refusal('Over the rate limit', { RATE_LIMITED: 'wait the seconds `Retry-After` gives' }, {
  'Retry-After': { description: 'Seconds to wait', schema: { type: 'integer', minimum: 1 } }
});

/** What every call with a JWT may be refused with */
const CALL_REFUSALS = {
  401: refusal('No JWT, or one refused', {
    NO_TOKEN: 'no JWT was sent',
    INVALID_JWT: 'the JWT is expired, altered or not this service\'s: exchange the API token again'
  }),
  403: refusal('Not allowed', { FORBIDDEN: 'the roles in the JWT don\'t allow this' }, undefined, { action: text('What the roles don\'t allow', 'people:search') }),
  429: RATE_LIMITED
};

const FAILED = { FAILED: 'the service failed: try again, and tell its Admins if it lasts' };

const picklist = (params: { operationId: string; list: 'orgs' | 'roles'; summary: string; description: string; curl: string }): Schema => ({
  operationId: params.operationId,
  tags: ['Picklists'],
  summary: params.summary,
  description: `${params.description}\n\n${params.curl}`,
  security: [{ jwt: [] }],
  parameters: [{
    name: 'If-None-Match', in: 'header', required: false, schema: { type: 'string' },
    description: 'The `ETag` of the list you hold: if it hasn\'t changed, the answer is `304` with no body'
  }],
  responses: {
    200: {
      description: 'The list, sorted by name',
      headers: { ETag: { description: 'The list\'s version', schema: { type: 'string' } } },
      content: {
        'application/json': {
          schema: {
            type: 'object', required: [params.list],
            properties: { [params.list]: { type: 'array', items: ref(params.list === 'orgs' ? 'UnitEntry' : 'RoleEntry') } }
          }
        }
      }
    },
    304: { description: 'The list you hold is current' },
    ...CALL_REFUSALS,
    500: refusal('The service failed', FAILED),
    503: refusal('The list could not be read', { LISTS_UNAVAILABLE: 'try again, and tell the service\'s Admins if it lasts' })
  }
});

const curl = (...lines: string[]): string => ['```bash', ...lines, '```'].join('\n');

/** The document, for the API at `apiUrl` (each landscape has its own; without it, the examples say <API URL>) */
export const openApiDocument = (apiUrl?: string): Schema => {
  const url = apiUrl ?? '<API URL>';
  return {
    openapi: '3.0.3',
    info: {
      title: 'Research admin API',
      version: DOCUMENT_VERSION,
      description: [
        'Lookups for research administration, for programs to call. Today it finds **BU people**, by BUID, email, name, unit, person type or Huron role; other lookups may join it.',
        'The service keeps no copy of anyone\'s data: each search asks the BU source (CDM) or Huron as it is made. Its logs keep what was searched for, for three months, never the records found.',
        'An **API token** is issued on this service\'s web page. Exchange it for a **JWT**, and send the JWT with every other request.',
        'The API is for programs, server to server: it sends no CORS headers, so a page of another site can\'t call it.',
        `Each API token may make ${DEFAULT_REQUESTS_PER_MINUTE} requests a minute, exchanges and calls alike, unless the landscape sets another limit.`,
        'Every refusal or failure is JSON, `{ "error": "<code>", "message": "<what to do>" }`. A message names the parameter at fault, never the value sent. An unknown path answers `404 NOT_FOUND`, and a method a path doesn\'t serve `405 METHOD_NOT_ALLOWED`.'
      ].join('\n\n')
    },
    servers: [{ url: apiUrl ?? '/', description: 'This landscape\'s API' }],
    tags: [
      { name: 'Access', description: 'Trade an API token for a JWT' },
      { name: 'People', description: 'Search for people' },
      { name: 'Picklists', description: 'Huron\'s units and roles, to search by. Refreshed from Huron daily' }
    ],
    paths: {
      '/api/v1/token/{userId}': {
        get: {
          operationId: 'exchangeToken',
          tags: ['Access'],
          summary: 'Exchange an API token for a JWT',
          description: [
            `The JWT lasts ${DEFAULT_JWT_LIFETIME_MINUTES} minutes, unless the landscape sets another lifetime, and never past the API token's own expiry. Get a new one when a call answers \`401 INVALID_JWT\`.`,
            'A revoked API token can\'t be exchanged, but JWTs it was already exchanged for work until they expire.',
            'The answer has the shape of Huron\'s external-token exchange, so integration-huron-person\'s `AuthToken` can make it.',
            curl(`curl -H "Authorization: Bearer <API token>" ${url}/api/v1/token/<your buPrincipal>`)
          ].join('\n\n'),
          security: [{ apiToken: [] }],
          parameters: [{
            name: 'userId', in: 'path', required: true, schema: { type: 'string' }, example: 'porky',
            description: 'The API token\'s owner: their buPrincipal, or `<buPrincipal>@bu.edu`'
          }],
          responses: {
            200: { description: 'The JWT itself, as plain text', content: { 'text/plain': { schema: { type: 'string' }, example: 'eyJhbGciOiJFUzI1NiIs...' } } },
            401: refusal('The exchange was refused', EXCHANGE_ERRORS),
            429: RATE_LIMITED,
            500: refusal('The service failed', FAILED)
          }
        }
      },
      '/api/v1/people/search': {
        post: {
          operationId: 'searchPeople',
          tags: ['People'],
          summary: 'Search for people',
          description: [
            'Every parameter given narrows the search, but for `roles`, which match any one of them. Give at least one of `sourceIdentifier`, `email`, `firstName`, `lastName`, `orgId`, `orgName` or `roles`.',
            'With a `sourceIdentifier` that finds someone, the other parameters are ignored. **Only a search by `sourceIdentifier` reaches the BU source**: every other one asks Huron, and finds only people who are in Huron.',
            'A search that finds one person answers their details; any other, a page of summaries (as does one split into several Huron queries, even for one person). For a whole list, search again with each answer\'s `cursor` until there is none.',
            'It is a POST so that no name or email lands in the URL you call.',
            curl(`curl -X POST ${url}/api/v1/people/search \\`, '     -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \\', '     -d \'{"lastName":"Duck","personType":"employee"}\'')
          ].join('\n\n'),
          security: [{ jwt: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: ref('SearchRequest'),
                examples: {
                  buid: { summary: 'One person, by BUID', value: { sourceIdentifier: 'U90000001' } },
                  name: { summary: 'By last name and person type', value: { lastName: 'Duck', personType: 'employee' } },
                  unit: { summary: 'A unit and those below it, by role', value: { orgId: '10000010', includeSubUnits: true, roles: ['Principal Investigator'] } }
                }
              }
            }
          },
          responses: {
            200: {
              description: 'One person\'s details, or a page of people (none, if no one matches)',
              content: {
                'application/json': {
                  schema: { oneOf: [ref('OnePerson'), ref('PeoplePage')] },
                  examples: {
                    one: {
                      summary: 'One person',
                      value: {
                        source: 'cdm',
                        display: {
                          sourceIdentifier: 'U90000001', firstName: 'Bugs', lastName: 'Bunny', email: 'bugs.bunny@acme.example',
                          title: 'Professor of Slapstick', personType: 'employee',
                          organization: { id: '10000011', name: 'Department of Slapstick', hrn: 'hrn:hrs:orgs:10000011' }
                        },
                        person: { '...': 'the whole record, as CDM holds it' }
                      }
                    },
                    several: {
                      summary: 'A page of people',
                      value: {
                        people: [{
                          sourceIdentifier: 'U90000002', hrn: 'hrn:hrs:persons:daffy', firstName: 'Daffy', lastName: 'Duck',
                          email: 'daffy.duck@acme.example', title: 'Lecturer', personType: 'employee',
                          organization: { id: '10000012', name: 'Department of Voice Acting', hrn: 'hrn:hrs:orgs:10000012' }, active: true
                        }],
                        total: 132,
                        cursor: 'eyJm...',
                        truncated: false
                      }
                    }
                  }
                }
              }
            },
            400: refusal('The search was refused', SEARCH_ERRORS),
            ...CALL_REFUSALS,
            500: refusal('The service failed', { ...FAILED, SEARCH_FAILED: 'the search failed: try again, and tell the service\'s Admins if it lasts' }),
            502: refusal('CDM or Huron failed, or didn\'t answer in time', { SOURCE_ERROR: 'try again' } satisfies Partial<Record<SearchErrorCode, string>>)
          }
        }
      },
      '/api/v1/orgs': {
        get: picklist({
          operationId: 'listUnits', list: 'orgs', summary: 'List the units',
          description: 'Every unit Huron holds, for a search\'s `orgId` or `orgName`.',
          curl: curl(`curl -H "Authorization: Bearer <JWT>" ${url}/api/v1/orgs`)
        })
      },
      '/api/v1/roles': {
        get: picklist({
          operationId: 'listRoles', list: 'roles', summary: 'List Huron\'s roles',
          description: 'Every role Huron holds, for a search\'s `roles`.',
          curl: curl(`curl -H "Authorization: Bearer <JWT>" ${url}/api/v1/roles`)
        })
      }
    },
    components: {
      securitySchemes: {
        apiToken: { type: 'http', scheme: 'bearer', bearerFormat: 'raa_<id>_<secret>', description: 'The API token, for the exchange only' },
        jwt: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'The JWT from the exchange' }
      },
      schemas: {
        SearchRequest: { type: 'object', additionalProperties: false, properties: SEARCH },
        OnePerson: { type: 'object', required: ['source', 'display'], properties: ONE_PERSON },
        PeoplePage: { type: 'object', required: ['people', 'truncated'], properties: PEOPLE },
        PersonDetails: { type: 'object', description: 'A field that isn\'t known is left out', required: ['personType'], properties: DISPLAY },
        PersonSummary: { type: 'object', description: 'A field that isn\'t known is left out', required: ['personType'], properties: SLIM },
        Unit: { type: 'object', description: 'A unit, with what is known of it', properties: UNIT },
        UnitEntry: { type: 'object', required: ['id', 'hrn', 'name'], properties: ORG },
        RoleEntry: { type: 'object', required: ['hrn', 'name'], properties: ROLE },
        Error: {
          type: 'object', required: ['error', 'message'],
          properties: {
            error: text('What went wrong, as a code'),
            message: text('What went wrong, and what to do')
          }
        }
      }
    }
  };
};
