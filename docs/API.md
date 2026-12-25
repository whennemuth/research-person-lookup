# Research person lookup: the API

Find BU people by BUID, email, name, unit, person type or Huron role, from a program. The service stores no person
data: each search asks the systems of record (the BU source, CDM, and Huron) as it is made.

- [Getting access](#getting-access)
- [The token exchange](#the-token-exchange)
- [Searching](#searching)
- [The picklists](#the-picklists)
- [Errors](#errors)
- [Limits](#limits)

## Getting access

You sign in to the service's web page with your BU login and, once an Admin has given you the `ApiUser` role, issue
an API token there for your program. Your program trades the token for a short-lived JWT and calls the API with that:

```mermaid
sequenceDiagram
  actor admin as Admin of the service
  actor you as You
  participant page as Service web page
  participant app as Your program
  participant api as API
  admin->>page: Give you the ApiUser role
  you->>page: Sign in with your BU login
  you->>page: Issue an API token
  page-->>you: The API token, shown once
  you->>app: Put the token in its secrets
  app->>api: GET /api/v1/token/{userId}, with the API token
  api-->>app: A JWT, valid for a short time
  app->>api: Searches and picklist requests, with the JWT
  api-->>app: Results
```

What you need:

1. **A role.** An Admin of the service gives you `ApiUser`, which lets you issue API tokens. (`Searcher` uses the web
   page's search only.)
2. **The API's URL.** The web page's **API tokens** tab shows it. It is the API Lambda's own Function URL
   (`https://<id>.lambda-url.<region>.on.aws`), which changes only if the function is replaced. Each landscape has its
   own. A program with AWS access to the account can also read it from the SSM parameter
   `/person-lookup/<landscape>/api-url`.
3. **An API token.** Issue one on the API tokens tab, with a label saying what it's for and, if you like, an expiry
   date. The token (`rpl_<tokenId>_<secret>`) is shown **once**: copy it into your program's secrets. The service keeps
   only a hash of it. You may hold up to 10 active tokens. To rotate one, issue a new one, switch to it, then revoke the
   old one.

The API is for programs, server to server: it sends no CORS headers, so a browser page can't call it.

## The token exchange

An API token is long-lived; each call to the API takes a short-lived JWT, which you get by exchanging the token:

```
GET <API URL>/api/v1/token/<your buPrincipal>
Authorization: Bearer <API token>
```

The answer is the JWT itself, as plain text (`Content-Type: text/plain`). It lasts an hour (as the landscape sets),
never past the token's own expiry; get a new one when it runs out (a `401 INVALID_JWT`). `userId`, the last part of
the path, is the token owner's buPrincipal (or `<buPrincipal>@bu.edu`).

This endpoint answers in the same shape as Huron's external-token exchange, so if your program already uses
integration-huron-person, its `AuthToken` client can do the exchange for you:

```typescript
import { AuthToken } from 'integration-huron-person';

const jwt = await new AuthToken({
  authMethod: 'externalToken',
  externalToken: process.env.LOOKUP_API_TOKEN!,   // rpl_...
  userId: 'porky',                                // the token owner's buPrincipal
  baseUrl: 'https://<id>.lambda-url.us-east-2.on.aws',
  loginSvcPath: '/api/v1/token/'
}).authenticate();
```

Or with curl:

```bash
JWT=$(curl -s -H "Authorization: Bearer $LOOKUP_API_TOKEN" "$API_URL/api/v1/token/porky")
```

Refusals are `401` with a JSON body:

| `error` | Why |
|---|---|
| `INVALID_TOKEN` | The token is malformed, unknown or wrong. No more is said. |
| `TOKEN_REVOKED`, `TOKEN_EXPIRED` | The token was revoked, or is past its expiry. |
| `WRONG_USER` | The path names someone other than the token's owner. |
| `NO_API_ROLE` | The owner no longer holds a role that issues API tokens. Their tokens work again if it is given back. |

A revoked token can't be exchanged, but **JWTs it was exchanged for keep working until they expire** (an hour at most),
since a call checks only the JWT.

## Searching

```
POST <API URL>/api/v1/people/search
Authorization: Bearer <JWT>
Content-Type: application/json

{ "lastName": "Smith", "personType": "employee" }
```

A search is a POST so that no name or email lands in a URL or a log of URLs. The web page's search tab builds the same
request as you fill in its form, and shows it.

### Parameters

| Parameter | Meaning |
|---|---|
| `sourceIdentifier` (alias `personid`) | A BUID: `U` and eight digits |
| `email` | A whole email address |
| `firstName`, `lastName` | Whole names (case doesn't matter) |
| `orgId` | A unit, by its BU code |
| `orgName` | A unit, by its whole name (`GET /api/v1/orgs` lists them). Give `orgId` or `orgName`, not both. |
| `includeSubUnits` | `true`: also people whose primary unit is below the unit given |
| `personType` | `employee`, `student` or `affiliate` |
| `roles` | Up to 5 Huron roles, by name or HRN (`GET /api/v1/roles` lists them): people holding **any** of them |
| `includeInactive` | `true`: also people Huron marks inactive (left out by default) |
| `pageSize` | People a page, 1 to 200 (default 100) |
| `cursor` | The previous page's `cursor`, with the same parameters, for the next page |

Every parameter given narrows the search (they are joined by "and"), but for `roles`, which match any one of them.
A unit matches a person's primary, secondary or additional unit; its sub-units (with `includeSubUnits`) match the
primary unit only.

### Which system is asked

1. **With `sourceIdentifier`**: the BU source (CDM) by BUID. Found there, that person is the answer, and other
   parameters are ignored. Not found, Huron by BUID. Still not found, Huron with the other parameters, if any.
2. **Anything else**: Huron, every parameter joined.
3. **Refused** (`400`): nothing given, `personType` alone (it would match most of BU), and a unit or role that isn't
   in the lists.

### One person

A search by BUID that finds someone answers that person:

```json
{
  "source": "cdm",
  "display": {
    "sourceIdentifier": "U12345678", "firstName": "José", "lastName": "García", "email": "jgarcia@bu.edu",
    "title": "Professor", "personType": "employee",
    "organization": { "id": "10000011", "name": "Chemistry", "hrn": "hrn:hrs:orgs:..." },
    "employer": { "id": "10000001", "name": "Boston University", "hrn": "hrn:hrs:orgs:..." }
  },
  "person": { "...": "the whole record, as CDM or Huron holds it" }
}
```

- `source` is `cdm` or `huron`: where the person was found.
- `display` holds the fields the sync sends to Huron (names, email, title and person type, the three units and the
  employer, and Huron's `active` flag), the same whichever system answered.
- `person` is the whole record, for roles allowed it (`ApiUser` and `Admin`).

### Several people

Any other search answers a page of slim records:

```json
{
  "people": [
    {
      "sourceIdentifier": "U12345678", "hrn": "hrn:hrs:persons:...", "firstName": "José", "lastName": "García",
      "email": "jgarcia@bu.edu", "title": "Professor", "personType": "employee",
      "organization": { "id": "10000011", "name": "Chemistry", "hrn": "hrn:hrs:orgs:..." }, "active": true
    }
  ],
  "total": 132,
  "cursor": "eyJm...",
  "truncated": false
}
```

- `total`: how many people match. It is absent when a search was split into several Huron queries (a long list of
  roles or sub-units), whose results may overlap.
- `cursor`: send it back, with the same parameters, for the next page. It is absent on the last page.
- `truncated`: `true` when more than 2,000 people match. The service serves the first 2,000; narrow the search for the
  rest.

To get a whole result, loop: search, add the page's people, and search again with its `cursor` until there is none.
A 2,000-person result at 200 a page takes 10 requests.

## The picklists

`GET /api/v1/orgs` and `GET /api/v1/roles`, with a JWT, give the units and Huron's roles, sorted by name, refreshed
from Huron daily:

```json
{ "orgs": [{ "id": "10000011", "hrn": "hrn:hrs:orgs:...", "name": "Chemistry", "parentHrn": "hrn:hrs:orgs:...", "active": true }] }
{ "roles": [{ "hrn": "hrn:hrs:lists:roles/pi", "name": "Principal Investigator", "description": "..." }] }
```

Each answer carries an `ETag`: send it back as `If-None-Match` and an unchanged list answers `304` with no body.

## Errors

Every refusal or failure is JSON, `{ "error": "<code>", "message": "<what to do>" }`. A message names the parameter at
fault, never the value you sent.

| Status | `error` | Why |
|---|---|---|
| 400 | `INVALID_SEARCH` | A parameter is malformed or unknown, or the combination isn't allowed (`personType` alone, nothing given, `orgId` with `orgName`) |
| 400 | `UNKNOWN_ORG`, `AMBIGUOUS_ORG` | The unit isn't in the list, or its name names several units (give `orgId`) |
| 400 | `UNKNOWN_ROLE` | A role isn't in the list |
| 400 | `TOO_BROAD` | The search would take too many Huron queries: fewer roles, or a smaller unit |
| 400 | `BAD_CURSOR` | The cursor is malformed, or came from a search with other parameters |
| 401 | `NO_TOKEN`, `INVALID_JWT` | No JWT, or one that is expired, altered or not this service's: exchange the token again |
| 401 | see [the exchange](#the-token-exchange) | The exchange refused the token |
| 403 | `FORBIDDEN` | The JWT's roles don't allow this route |
| 404, 405 | `NOT_FOUND`, `METHOD_NOT_ALLOWED` | No such route, or not with this method |
| 429 | `RATE_LIMITED` | Over the rate limit: wait the seconds `Retry-After` gives |
| 502 | `SOURCE_ERROR` | CDM or Huron didn't answer: try again |
| 500, 503 | `FAILED`, `LISTS_UNAVAILABLE` | The service failed: try again, and tell its Admins if it lasts |

## Limits

- **Only a BUID search reaches the BU source.** CDM looks people up by BUID only, so every other search asks Huron and
  finds only people who are in Huron.
- **Names and emails must be whole** (case doesn't matter): Huron has no "starts with" or "contains".
- **`personType: employee` misses people with no title** in Huron (a few dozen).
- **At most 2,000 people a search** (`truncated`), 200 a page, 5 roles.
- **60 requests a minute per API token** (as the landscape sets), exchanges and calls alike. Past it, `429` with
  `Retry-After`.
- **The audit**: each search is recorded with who made it (the token's owner and the token), when, the parameters and
  the count. A BUID, email or name is recorded as a keyed hash, never as given. Exchanges are recorded too. Records are
  kept 90 days.
