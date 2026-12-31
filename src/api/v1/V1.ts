/**
 * Version 1 of the API: its routes. The rest of its contract is beside this file: the search's parameters and answers,
 * the picklists, the errors, and the specification that describes them all (OpenApi.ts). What it answers is held by
 * test/api/v1/Contract.test.ts. How versions work, and where a change goes: ../README.md.
 */
import { ApiVersion } from '../ApiVersion';
import { answerPeopleSearch, auditPeopleSearch } from './PeopleSearch';
import { answerPicklist } from './Picklists';

export const V1: ApiVersion = {
  name: 'v1',
  routes: {
    '/people/search': { POST: { action: 'people:search', answer: answerPeopleSearch, audit: auditPeopleSearch } },
    '/orgs': { GET: { action: 'lists:read', answer: event => answerPicklist(event, 'orgs') } },
    '/roles': { GET: { action: 'lists:read', answer: event => answerPicklist(event, 'roles') } }
  }
};
