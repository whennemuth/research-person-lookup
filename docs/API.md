# Research admin API: a guide for client developers

Lookups for research administration, for programs to call. Today the service finds **BU people**, by BUID, email, name,
unit, person type or Huron role; other lookups may join it. It keeps no copy of anyone's data: each search asks the
systems of record (the BU source, CDM, and Huron) as it is made.

**The routes, parameters, answers and errors are in the API's specification**, on the **API** tab of the service's web
page, for anyone with a role. You can download it there as an OpenAPI document, for Postman or a client generator. This
guide covers the rest: how to get in, how a search works, and its limits.

- [Getting access](#getting-access)
- [The token exchange](#the-token-exchange)
- [Searching for people](#searching-for-people)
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
2. **The API's URL.** It is the web page's host, `https://<landscape>.api.research-test.bu.edu`, and the page's **API
   tokens** tab shows it. Each landscape has its own. Use `https://`: a plain `http://` request is refused, not
   redirected. A program with AWS access to the account can also read the URL from the SSM parameter
   `/res-admin-api/<landscape>/api-url`.
3. **An API token.** Issue one on the API tokens tab, with a label saying what it's for and, if you like, an expiry
   date. The token (`raa_<tokenId>_<secret>`) is shown **once**: copy it into your program's secrets. The service keeps
   only a hash of it. You may hold up to 10 active tokens. To rotate one, issue a new one, switch to it, then revoke the
   old one.

The API is for programs, server to server: it sends no CORS headers, so a page of another site can't call it.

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
  externalToken: process.env.LOOKUP_API_TOKEN!,   // raa_...
  userId: 'porky',                                // the token owner's buPrincipal
  baseUrl: 'https://<landscape>.api.research-test.bu.edu',
  loginSvcPath: '/api/v1/token/'
}).authenticate();
```

Or with curl:

```bash
JWT=$(curl -s -H "Authorization: Bearer $LOOKUP_API_TOKEN" "$API_URL/api/v1/token/porky")
```

A revoked token can't be exchanged, but **JWTs it was exchanged for keep working until they expire** (an hour at most),
since a call checks only the JWT.

## Searching for people

```
POST <API URL>/api/v1/people/search
Authorization: Bearer <JWT>
Content-Type: application/json

{ "lastName": "Smith", "personType": "employee" }
```

A search is a POST so that no name or email lands in the URL your program calls. The web page's Search tab builds the same
request as you fill in its form, and shows it. The specification lists every parameter. `GET /api/v1/orgs` and
`GET /api/v1/roles` list the units and Huron roles to search by.

Every parameter given narrows the search (they are joined by "and"), but for `roles`, which match any one of them.
A unit matches a person's primary, secondary or additional unit; its sub-units (with `includeSubUnits`) match the
primary unit only.

### Which system is asked

1. **With `sourceIdentifier`**: the BU source (CDM) by BUID. Found there, that person is the answer, and other
   parameters are ignored. Not found, Huron by BUID. Still not found, Huron with the other parameters, if any.
2. **Anything else**: Huron, every parameter joined.
3. **Refused** (`400`): nothing given, `personType` alone (it would match most of BU), and a unit or role that isn't
   in the lists.

### What comes back

A search that finds one person answers that person: `display`, the fields the sync sends to Huron, the same whichever
system answered, and for an `ApiUser` or `Admin` `person`, the whole record as that system holds it. Any other search
answers a page of people, each a short summary.

A unit with several roles, or with many sub-units, takes several Huron queries. It always answers pages, with no
`total`, and a person who matches in more than one way can appear on more than one page: drop repeats by `hrn`.

To get a whole list, loop: search, add the page's people, and search again with its `cursor` and the same parameters
until an answer has none. A 2,000-person result at 200 a page takes 10 requests.

Most searches answer within seconds. When the system asked fails, or hasn't answered after 55 seconds (as the landscape
sets), the answer is `502 SOURCE_ERROR`, naming it: try again. Give your client a timeout of a minute or more, so that it
gets that answer.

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
- **The service's logs**: the requests a search makes to CDM and Huron are logged for three months, with the BUID, email or
  name searched for, never the records found. Only people who run the service can read them.
