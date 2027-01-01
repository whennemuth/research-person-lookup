# Research admin API

A lookup service for research administration, which other applications call for what BU's and Huron's systems of record
hold. Today it finds [people](#finding-people); other lookups may join that one. It keeps no copy of anyone's data: each
search asks the systems of record (the BU CDM source API and Huron's API) at request time. A web page behind Shibboleth
sign-in offers a showcase search, API token issuance and administration of the service's users and roles.

**Why use it.** Technically, a client could call the BU CDM and Huron APIs itself, so why use this service? A search
here is one request; without the service, the client would do the same work itself, against two systems of record
with different APIs. In design-pattern terms the service is a **Facade**: one simple interface in front of a more
complicated set of subsystems. Its translation of parameters and records also draws on the **Adapter** pattern, and
its tokens, roles, rate limit and audit are what an API gateway would add. **A client holds one API token**, not CDM's
or Huron's credentials; access goes by role, and every search is audited with identifying values masked.

**References & Deeper dives**: 
  - How to deploy a landscape: [The CDK app](#the-cdk-app), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
  - The API, for client developers: [API tokens and the API](#api-tokens-and-the-api), the guide
    [docs/API.md](docs/API.md), and the specification on the page's API tab.
  - The rules of the people search in full: [The people search](#the-people-search) and
    [Which system is asked](docs/API.md#which-system-is-asked).

## Finding people

A search finds BU people by BUID, email, name, unit, person type or Huron role. What it does for a client:

- **It picks the system, and falls back.** A BUID, the most exact parameter, goes first to CDM, BU's own record, and
  a person found there is the answer. If CDM doesn't have them, the search asks Huron by BUID, then Huron with the
  request's other parameters. Every other search goes to Huron, since CDM finds people by BUID only.
- **It combines the parameters into Huron's query language.** A unit, given by its BU code or name, is matched in any
  of a person's three unit fields (and, if asked, in the units below it). Roles are given by name. A person type
  becomes conditions on the title the sync gives each person. Huron's filters have no parentheses, and the CDN in
  front of Huron refuses long URLs, so the service writes the and/or groups itself. When a search is too long for one
  request, it splits it over several and pages through them behind one cursor.
- **It answers in one shape**: the same fields for a person whichever system found them, mapped as the sync maps
  them into Huron.
- **It always answers.** A search has one time limit for all it asks (`SEARCH_TIME_LIMIT_SECONDS`, 25 by default; the stack
  sets it just below what each Lambda may take). If CDM or Huron hasn't answered by then, the search ends as
  `502 SOURCE_ERROR`, and is audited like any other.
- **It turns away searches that can't work** before asking anyone: no parameters, a person type alone, or a unit or
  role that doesn't exist.

## How it works

Every request follows the same path: a caller starts it, one of the service's Lambda handlers (programs that AWS runs
only when called) does the work, and the handler uses the data stores it needs.

```mermaid
flowchart LR
  callers["Callers"]
  lambda["Lambda handlers"]
  subgraph data["Data Stores"]
    sysrec["Systems of record, read-only"]
    secmgr["AWS Secrets Manager"]
    db[("DynamoDB tables")]
  end

  callers -- "UI, get token, refresh" --> lambda
  lambda <--> sysrec
  lambda <--> secmgr
  lambda <--> db
```

Each kind of request has its own diagram below: the refresh in [Units and roles](#units-and-roles), the web page in
[Roles and routes](#roles-and-routes), the API in [API tokens and the API](#api-tokens-and-the-api).

## Run it locally

```bash
npm install
npm run dev                                         # http://localhost:3000/, signed in as bugs, an Admin
npm run dev -- --user porky --roles ApiUser
npm run dev -- --roles none                         # the no-access page
npm run dev:watch                                   # restarts when a TypeScript file changes
```

The local server needs nothing deployed and no AWS access:

- **Both Lambdas on one port**: `/api/v1` and below go to the API handler (`src/handlers/ApiHandler.ts`), everything
  else to the UI handler (`src/handlers/UiHandler.ts`). Deployed, CloudFront does the same at the landscape's one host,
  with the Shibboleth edge functions in front of the UI only.
- **The local sign-in** (`scripts/LocalSignIn.ts`) stands in for the edge functions: every page request arrives
  signed in as the local user, with a JWT signed by a key pair made at start-up, which the UI handler verifies as it
  would the real one. API requests skip it, as they do deployed. The page lists the sample users
  (`src/services/offline/SampleUsers.ts`) to switch between.
- **In-memory stores** (`src/services/ServiceProvider.ts`): offline means `LOCAL_OFFLINE=true` and not in Lambda, and
  sample data refuses to load in Lambda.
- **Sources**: `--sources sample` (the default) searches fictional people (`src/services/offline/SamplePeople.ts`).
  `--sources live --landscape <name>` searches a landscape's real CDM and Huron, read-only, with its integration config
  (`src/search/live/LiveConfig.ts`): the landscape's config secret (AWS credentials needed), or without AWS a
  `config.json` named by `INTEGRATION_CONFIG_PATH` and the credentials in `DATATARGET_`/`DATASOURCE_` variables, in
  `scripts/LocalLaunch.env`.
- **Units and roles**: the in-memory org and role tables are filled on first use by a refresh from the sample lists,
  or with live sources from the landscape's Huron (about 10 seconds, once per server start). `GET /api/orgs` and
  `GET /api/roles` serve them as picklists, with an ETag.
- **The page** (`templates/`) shows each role its tabs, in this order: API (the API's specification, below) for every
  role, API tokens for ApiUser and Admin, Administration (who holds which roles, and the audit trail) for Admin, and
  Your role (the role guides, below) and Search for every role. It opens on the first, or the one named after the `#`
  in the address. A user without a role gets the no-access page. Its template, styles and script are read from
  `templates/`, and the guides from `guides/`, on each page load, so an edit needs only a reload. The tabs are a
  column on the left; on a screen up to 64rem wide they are a menu, under a button naming the current tab. On a phone
  (up to 40rem) the fields fill the screen and each table row is a block, its cells labeled with their column
  headings. The look is plain CSS in BU's red and black, its colors named at the top of `templates/page.css`; a new
  tab needs an icon in `templates/page.mustache`.
- **The search** answers `POST /api/search` (a JSON body of parameters); ApiUser and Admin also get a person's whole
  record. The Search tab's form asks it: one person by BUID, or a list fetched a page at a time up to the ceiling
  (2,000) and then narrowed and shown 10 at a time in the page, with the request the API would take shown beneath.
  Looking up one of the list shows the wait, then the person or the failure, in the panel above it. The form grays out
  what can't be combined (a unit's code and name, sub-units without a unit) and shows other refusals with its own
  labels in place of the parameters' names; the search itself still checks everything. When a BUID isn't found and the
  other fields were used, a notice says so.
- **The audit trail** is kept in memory, its masks keyed by a key made at start-up.
- **The API** is at `http://localhost:3000/api/v1`, with the tokens issued on the API tokens tab. The JWT signing key
  is made at start-up and tokens are kept in memory, so a restart forgets both: issue a new token after one.

Settings can also go in `scripts/LocalLaunch.env` (git-ignored; copy `LocalLaunch.env.example`); flags win over them.
`.claude/launch.json` names the server (`research-admin-api-dev`) for the Claude desktop app's preview pane.

## The CDK app

One stack per landscape, `${STACK_ID}-${TAGS.Landscape}` (`res-admin-api-<landscape>`), from
`context/<landscape>.context.json` (else `context/context.json`; both git-ignored). Without either, synth uses
`context/example.context.json`, whose placeholder values must never be deployed. The stack name is held to 25
characters (`lib/StackName.ts`), as the Shibboleth construct names a bucket after it: hence `res-`, not `research-`.

```bash
npx cdk synth -c landscape=staging
```

It holds the six tables, the UI Lambda behind CloudFront and the Shibboleth construct (`lib/SignIn.ts`), the API
Lambda behind the same CloudFront distribution without the sign-in (`lib/ApiBehaviors.ts`), and the refresh Lambda with
its daily schedule. The context (`context/IContext.ts`) holds every setting and **names** the secrets, never their
values: the landscape's integration config secret (the fargate stack's) and the service's own (its keys and
credentials, made by the `LOOKUP_SERVICE_SECRET` harness before the first deploy). The Lambdas are granted read access and read them when they start. A landscape's synth needs AWS
credentials; with only the example context it runs without them, leaving out the sign-in. Everything about deploying:
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Units and roles

`src/lists/` keeps Huron's units and roles in two tables, so the search and the picklists never read Huron's whole
unit list on a request. The refresh (`Refresh.ts`) reads both lists, writes every entry, then deletes what it didn't
see; it changes nothing when a read fails, and refuses to empty a table or delete more than half of it. Deployed, the
refresh Lambda runs it each morning and once when the stack is first created, so the lists are never empty; the other
Lambdas read the tables again after an hour.

```mermaid
flowchart LR
  subgraph callers["Callers"]
    schedule(["EventBridge schedule, daily"])
    trigger(["CloudFormation trigger, once at stack creation"])
  end

  subgraph handlers["Lambda handlers"]
    refresh["<b>Refresh handler</b> (RefreshHandler.ts)<br/>no routes: invoked"]
  end

  subgraph systems["Systems of record, read-only"]
    huron["<b>Huron API</b><br/>units, roles<br/><i>HuronClient</i>"]
  end
  sm["<b>AWS Secrets Manager</b><br/>the service's secret,<br/>the integration config secret<br/><i>ServiceProvider.load()</i>"]

  subgraph dynamo["DynamoDB tables"]
    orgs[("orgs<br/><i>ListStores</i>")]
    roles[("roles<br/><i>ListStores</i>")]
  end

  schedule --> refresh
  trigger -.-> refresh

  refresh -- "units, roles" --> huron
  refresh --> sm

  refresh -- rw --> orgs
  refresh -- rw --> roles
```

To try a refresh (counts only; `LOOKUP_REFRESH_SOURCES=live` reads a landscape's Huron):

```bash
npx tsx src/lists/Refresh.ts
```

## The people search

`src/search/` decides which system to ask and how, with no Lambda or HTTP in it, and nothing of the API's
versions. The page and the API both reach it through version 1 of the API (`src/api/v1/PeopleSearch.ts`), which checks
the request and words the answer.

- **A BUID** goes to CDM first (a found person is answered as the sync would map them, through integration-huron-
  person's `DataMapper`), then to Huron by `sourceIdentifier`, then, if other parameters narrow it, rule 2.
- **Anything else** is one Huron search, every parameter `and`-ed. `HuronQuery.ts` writes it in Huron's filter syntax
  (no parentheses: and-groups joined by `or`, a unit distributed over its three unit fields and each role), and splits
  it over several requests when one would pass the CDN's URL limit or name a unit field twice, which Huron refuses (so
  a unit with several roles takes a request a role); a cursor then pages through them in turn.
- **Responses**: one person as their display subset (plus the whole record for `fullRecords`), several as slim
  records a page at a time, up to a ceiling of 2,000.
- **Each request to CDM and Huron is logged** (`src/search/live/RequestLog.ts`): its URL, with the BUID, name or email
  searched for, its status and its time, so that a search can be traced. No record and no credential is: a CDM record
  that can't be mapped is logged by its BUID and the error alone. The logs are kept three months.

To try a search without the server (counts only, unless `LOOKUP_SEARCH_SHOW_PEOPLE=true`; live sources also log their
requests, which name what was searched for):

```bash
LOOKUP_SEARCH_REQUEST='{"lastName":"Bunny"}' npx tsx src/api/v1/PeopleSearchHarness.ts
```

See `example-env.md` for its settings, live sources included.

## Roles and routes

People use the service through its web page. CloudFront, Amazon's service in front of the page, sends anyone not yet
signed in to BU's login (the BU Shibboleth IdP) and passes only signed-in requests on to the UI handler. Those
requests are of two kinds:

- **The page itself** (`GET /`): the parts of the page the person's roles allow (the tables below). A Searcher can
  use the page's search, a showcase of what the API does: it shows, beneath each result, the request an application
  would send the API for the same search.
- **The page's own requests** (`/api/...`): searches, the picklists, tokens, role assignments and the audit trail.
  Searches go to CDM and Huron as the API's do, and each one is recorded in the audit table.

```mermaid
flowchart LR
  subgraph callers["Callers"]
    person(["Person, in a browser"])
  end

  subgraph edge["CloudFront"]
    cf["Distribution for<br/>&lt;landscape&gt;.api.research-test.bu.edu<br/>with the Shibboleth sign-in edge functions"]
  end
  idp["BU Shibboleth IdP"]

  subgraph handlers["Lambda handlers"]
    ui["<b>UI handler</b> (UiHandler.ts)<br/>Function URL, reached only through CloudFront<br/>GET /<br/>GET /api/me<br/>POST /api/search<br/>GET /api/orgs, GET /api/roles<br/>GET /api/openapi.json<br/>GET /api/access<br/>GET, PUT, DELETE /api/access/{person}<br/>GET, POST /api/tokens<br/>DELETE /api/tokens/{tokenId}<br/>GET /api/audit"]
  end

  subgraph systems["Systems of record, read-only"]
    cdm["<b>BU CDM source API</b><br/>people, current terms<br/><i>LiveCdmSource, BuCdmCurrentTermsDataSource</i>"]
    huron["<b>Huron API</b><br/>people<br/><i>HuronClient</i>"]
  end
  sm["<b>AWS Secrets Manager</b><br/>the service's secret,<br/>the integration config secret<br/><i>ServiceProvider.load()</i>"]

  subgraph dynamo["DynamoDB tables"]
    orgs[("orgs<br/><i>ListStores</i>")]
    roles[("roles<br/><i>ListStores</i>")]
    access[("access<br/><i>AccessStore</i>")]
    tokens[("tokens<br/><i>TokenStore</i>")]
    audit[("audit<br/><i>AuditStore</i>")]
  end

  person -- HTTPS --> cf
  cf -. "SAML sign-in" .- idp
  cf -- "signed-in requests" --> ui

  ui -- search --> cdm
  ui -- search --> huron
  ui --> sm

  ui -- r --> orgs
  ui -- r --> roles
  ui -- rw --> access
  ui -- rw --> tokens
  ui -- rw --> audit
```

Every UI request passes origin verification (deployed: it came through CloudFront), the sign-in, and one gate
(`src/authorization/Gate.ts`), which refuses by default: every `/api` route but `/api/me` needs an action, granted by
one of the person's roles (`src/authorization/Roles.ts`), and an `/api` route without a mapping is closed to everyone.
Every response starts from the headers in `src/handlers/ResponseHeaders.ts`: not cached, `nosniff`, and JSON with its
charset, since the sign-in's edge function turns a bare `application/json` into `text/html`.

| Role | Can |
|---|---|
| `Searcher` | search and read the API's specification (`people:search`), and read the picklists (`lists:read`) |
| `ApiUser` | also see a person's whole record (`person:full`) and manage their own API tokens (`tokens:own`) |
| `Admin` | also manage anyone's tokens (`tokens:all`), assign roles (`access:admin`), read the audit trail (`audit:read`) |

| Route | Needs |
|---|---|
| `GET /` | a sign-in: the page, or the no-access page |
| `GET /api/me` | a sign-in: who is asking, their roles and actions |
| `POST /api/search` | `people:search` |
| `GET /api/orgs`, `GET /api/roles` | `lists:read` |
| `GET /api/openapi.json` | `people:search`: the API's specification, for the API tab |
| `GET /api/access`, `GET` / `PUT` / `DELETE /api/access/{person}` | `access:admin`: who holds which roles; a change that would leave no Admin is refused `409 LAST_ADMIN` |
| `GET` / `POST /api/tokens`, `DELETE /api/tokens/{tokenId}` | `tokens:own`: list, issue and revoke API tokens; with `tokens:all`, everyone's |
| `GET /api/audit?actor=&event=&limit=&cursor=` | `audit:read`: the audit trail, newest first |

Who holds which role is in the access table (`src/authorization/AccessStore.ts`; in memory locally, seeded with the
sample users' roles). The no-access page names `ACCESS_CONTACT` as whom to ask, or else the service's Admins.

## API tokens and the API

An application trades its API token for a JWT and searches with that. Every request counts against a per-token
limit, and exchanges and searches are recorded in the audit table. How a developer gets a token and uses it, step by
step: [docs/API.md](docs/API.md#getting-access).

```mermaid
flowchart LR
  subgraph callers["Callers"]
    client(["Client application, server to server"])
  end

  subgraph edge["CloudFront"]
    cf["Distribution for<br/>&lt;landscape&gt;.api.research-test.bu.edu<br/>/api/v1/*: HTTPS only, no sign-in, no cache"]
  end

  subgraph handlers["Lambda handlers"]
    api["<b>API handler</b> (ApiHandler.ts)<br/>Function URL, reached only through CloudFront<br/>GET /api/v1/token/{userId}<br/>POST /api/v1/people/search<br/>GET /api/v1/orgs, GET /api/v1/roles"]
  end

  subgraph systems["Systems of record, read-only"]
    cdm["<b>BU CDM source API</b><br/>people, current terms<br/><i>LiveCdmSource, BuCdmCurrentTermsDataSource</i>"]
    huron["<b>Huron API</b><br/>people<br/><i>HuronClient</i>"]
  end
  sm["<b>AWS Secrets Manager</b><br/>the service's secret,<br/>the integration config secret<br/><i>ServiceProvider.load()</i>"]

  subgraph dynamo["DynamoDB tables"]
    orgs[("orgs<br/><i>ListStores</i>")]
    roles[("roles<br/><i>ListStores</i>")]
    access[("access<br/><i>AccessStore</i>")]
    tokens[("tokens<br/><i>TokenStore</i>")]
    rate[("rate<br/><i>RateStore</i>")]
    audit[("audit<br/><i>AuditStore</i>")]
  end

  client -- "HTTPS: API token, then JWT" --> cf
  cf -- "/api/v1/*" --> api

  api -- search --> cdm
  api -- search --> huron
  api --> sm

  api -- r --> orgs
  api -- r --> roles
  api -- r --> access
  api -- rw --> tokens
  api -- rw --> rate
  api -- w --> audit
```

The API answers at the page's host. The same CloudFront distribution sends the paths of each version (`/api/v1/*`) to
the API's Lambda (`lib/ApiBehaviors.ts`), without the page's sign-in: the tokens below are what it checks. Plain
`http://` is refused, not redirected, since a redirect would come after the token was sent unencrypted. The Lambda
refuses whatever didn't come through CloudFront.

Programs call the API (`src/handlers/ApiHandler.ts`) with a JWT, which they get by exchanging an API token. What a
version of the API takes and answers is in its own folder (`src/api/v1/`): [src/api/README.md](src/api/README.md)
explains how the API is versioned and where a change goes. Tokens are issued on the API tokens tab
(`src/handlers/TokenRoutes.ts`), by anyone whose role grants `tokens:own`:

- **A token** is `raa_<tokenId>_<secret>` (`src/api/ApiTokens.ts`). It is shown once, when issued: the tokens table
  keeps only a SHA-256 hash of the secret. It has a label, and an optional expiry date (the end of that day, UTC).
  A person holds at most 10 active tokens; to rotate one, issue a new one, then revoke the old. A revoked token stays
  listed, revoked. An Admin sees and revokes everyone's.
- **The exchange** (`src/api/Exchange.ts`): `GET /api/v1/token/{userId}` with `Authorization: Bearer <token>`
  answers a JWT as plain text. This is the shape of Huron's external-token exchange, so integration-huron-person's
  `AuthToken` works with the API's URL as `baseUrl` and `/api/v1/token/` as `loginSvcPath`. `userId` is the token
  owner's buPrincipal (or `<buPrincipal>@bu.edu`). A token that doesn't verify gets `401 INVALID_TOKEN`; a verified
  one is refused `TOKEN_REVOKED`, `TOKEN_EXPIRED`, `WRONG_USER` or `NO_API_ROLE` (its owner no longer holds a role
  granting `tokens:own`).
- **The JWT** (`src/api/ApiJwt.ts`) is ES256, carries the owner (`sub`), the token (`tid`) and the owner's roles, and
  lasts `API_JWT_LIFETIME_MINUTES` (60 by default), never past the token's expiry. The API checks it with the public
  key alone, with no table read, so **a revoked token's JWTs keep working until they expire**.
- **The routes**: `POST /api/v1/people/search` (`people:search`; whole records with `person:full`),
  `GET /api/v1/orgs` and `GET /api/v1/roles` (`lists:read`, with an ETag), each needing what the JWT's roles grant.
  No CORS headers: it is for programs, server to server, not for the pages of other sites.
- **The rate limit** (`src/api/RateLimit.ts`): `RATE_LIMIT_PER_MINUTE` requests per token per minute (60 by default),
  exchanges and calls alike; past it, `429 RATE_LIMITED` with `Retry-After`.

```bash
curl -H "Authorization: Bearer <API token>" http://localhost:3000/api/v1/token/porky     # the JWT
curl -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
     -d '{"sourceIdentifier":"U90000005"}' http://localhost:3000/api/v1/people/search
```

| Variable | What |
|---|---|
| `API_URL` | The API's URL: the JWTs' issuer and audience. Locally `http://localhost:<PORT>`; deployed, `https://` and the landscape's host name (`ORIGIN.subdomain`) |
| `API_JWT_PRIVATE_KEY`, `API_JWT_KID` | Locally, the signing key (PEM; `\n` for line breaks on one line) and its id, else a key made at start-up (`local`). Deployed, the service secret's `apiJwtPrivateKey` and `apiJwtKid` |
| `API_JWT_LIFETIME_MINUTES` | The JWTs' lifetime (default 60) |
| `RATE_LIMIT_PER_MINUTE` | Requests per token per minute (default 60) |
| `TOKENS_TABLE`, `RATE_TABLE` | The tokens table (with its `owner-index`) and the rate table (TTL on `expiresAt`), deployed |

**The specification** (`src/api/v1/OpenApi.ts`) is an OpenAPI 3.0 document of the routes, parameters, answers and
errors. The page's API tab shows it to every role with Swagger UI, loaded from jsDelivr when the tab is first shown, and
offers it for download (`GET /api/openapi.json`). It is read only: the page
makes no API requests, which need an API token. It is written in code so that it can't drift far from the API: its
limits are the code's constants and its fields and most error codes are keyed by the code's types, so a mismatch fails
the build, and tests compare its routes with those served, its search parameters with what the search accepts, and its
answers with real ones. To add a route, add it to `src/api/v1/V1.ts` and to the document's `paths`.

**Two tests guard version 1's clients** (`test/api/v1/`). `Contract.test.ts` sends the API about 100 requests on the
sample data and compares each whole answer with the one saved in `ContractAnswers.json`, so a change in who is found
fails it as surely as a renamed field. `Released.test.ts` fails when the specification differs from the last one released
(`ReleasedOpenApi.json`) and `DOCUMENT_VERSION` wasn't raised. Each says in its first comment when and how to save its
file again. `test/api/Boundaries.test.ts` keeps what the versions share from importing a version's code.

[docs/API.md](docs/API.md) is the guide for client developers: getting access, how a search works and its limits.

## The audit trail

`src/audit/` records, once each request is answered, refused or not:

- every search, from the page or the API: who (the user, or the token's owner and the token), the parameters, the
  people found, the outcome;
- token exchanges of tokens that exist, token issues and revocations, and role changes.

A BUID, email or first or last name is recorded as a keyed hash (`hmac:...`, HMAC-SHA-256 under `AUDIT_HMAC_KEY`): the
same value masks the same, so repeated searches for one person show, but the value can't be read back. Units, roles,
person type and flags are kept as given; a cursor only as `(given)` (it holds a hash of the search); an unknown
parameter by name only. Not recorded: a 429, and an API request with no verified token or JWT. Writing the audit never
fails a request. Records are kept 90 days (TTL on `expiresAt`). The Administration tab lists them, by person or event.

| Variable | What |
|---|---|
| `AUDIT_TABLE` | The audit table (partition `pk`, sort `sk`, the `actor-index`), deployed |
| `AUDIT_HMAC_KEY` | Locally, the masks' key (at least 16 characters), else a key made at start-up. Deployed, the service secret's `auditHmacKey` |

## Role guides

`guides/*.md` are the page's **Your role** tab: `overview.md` for everyone with a role, and one guide per role
(`ROLE_GUIDES` in `src/templates/Guides.ts`). A person sees the guide of every role their roles cover, most capable
first, so an Admin also sees ApiUser's and Searcher's, and each guide covers only what its role adds. Diagrams are
```` ```mermaid ```` blocks. The Markdown is converted to HTML with `marked` at build time (and locally on each page
load; `src/templates/Markdown.ts`), and Mermaid.js, loaded from jsDelivr when the tab is first shown, draws the
diagrams in the browser (`templates/page.js`). The approach is pi-status's. When a role's work changes, update its
guide in the same change.

Each diagram color has one meaning in every guide, as in pi-status. Copy the `classDef` lines a diagram needs into it
(so the colors also show in VS Code and GitHub previews), then assign them with `class <node ids> <name>`:

| Class | Meaning | Definition |
|---|---|---|
| `you` | The steps the guide's reader takes | `classDef you fill:#dbe8f6,stroke:#2c5a8c,stroke-width:2px,color:#1f2328` |
| `other` | Someone or something else: another role, the service, CDM or Huron | `classDef other fill:#f1f2f4,stroke:#8c959f,color:#1f2328` |
| `good` | A good outcome or settled state (found, active, replaced) | `classDef good fill:#e3f4e6,stroke:#1a7f37,color:#1f2328` |
| `wait` | Waiting or needs attention | `classDef wait fill:#fff3d6,stroke:#9a6700,color:#1f2328` |
| `stop` | Stopped or ended (no one found, refused, revoked, expired) | `classDef stop fill:#fbe4e3,stroke:#c4302b,stroke-dasharray:5 3,color:#1f2328` |

Sequence diagrams don't take classes: put the reader's participant in `box rgb(219,232,246) You … end`. Decision
diamonds and start and end points keep Mermaid's default look unless a class says otherwise. Keep each line of a
label to about 22 characters (break it with `<br/>`): Mermaid wraps longer ones awkwardly. Mermaid turns an email
address in a label into an "Unsupported markdown: link": keep addresses out of diagrams.

## Check your work

- `npm run build`: write the page's constants from `templates/` and `guides/` (`npm run build:templates`), then
  type-check (`tsc`, no output files). A test fails when the constants are out of date.
- `npm test`: the Jest tests.
- `npx cdk synth`: synthesize the stack from the example context (no AWS needed); `-c landscape=<name>` for a
  landscape's (AWS needed). The CDK tests synthesize without bundling the Lambdas; a real synth bundles them.
- `npx cdk deploy` changes a real AWS account: never without the go-ahead.

## Layout

| Path | What |
|---|---|
| `bin/`, `context/` | The CDK app; the landscape contexts and their type (`IContext.ts`, over shibboleth-sp-at-edge's) |
| `lib/` | The stack (`ResearchAdminApiStack.ts`), the sign-in (`SignIn.ts`), the API's paths at the page's host (`ApiBehaviors.ts`), where resources show in the CloudFormation console's tree (`ConsoleTree.ts`), the synth-time secret checks, resource names, the stack name and the tagging |
| `src/api/` | What every version of the API shares: API tokens and their table, the JWTs, the exchange, the rate limit, and the versions served (`Versions.ts`); [how versions work](src/api/README.md) |
| `src/api/v1/` | Version 1: its routes, the search's parameters and answers, the picklists, the errors, the specification (`OpenApi.ts`), and a harness that runs one search |
| `src/api/v2/` | No code: a note on where a version 2 would go |
| `src/audit/` | The audit trail: its store, the masking, what each request records |
| `src/authorization/` | The roles and actions, the gate, the access table |
| `src/handlers/` | The UI, API and refresh Lambda handlers, the administration and token routes, and how requests are read and responses written |
| `src/platform/` | Pieces copied from pi-status (themselves mostly from the fargate dashboard), each naming its source in its first comment: claims verification, the principal, authentication, Lambda event types, the local server. And two small helpers of our own: `Once.ts`, `TimeLimit.ts` |
| `src/lists/` | The org and role tables (in memory and DynamoDB) and their refresh |
| `src/search/` | The search core, which knows nothing of the API's versions: rules, Huron's filter syntax, cursors, records; `live/` asks the real CDM and Huron |
| `src/services/` | `ServiceProvider`, the service's secret (and its harness), and in `offline/` the sample users, people, units and roles and the stand-in sources |
| `src/templates/` | The template service, the guides' Markdown conversion and which guides a person sees, and the constants `npm run build:templates` writes |
| `templates/` | The page: its Mustache template, styles and script |
| `guides/` | The role guides, Markdown with Mermaid diagrams, shown on the page's Your role tab |
| `scripts/` | The local launcher, its options, the local sign-in, and the template build |
| `docs/` | The API's guide for client developers (`API.md`) and deploying a landscape (`DEPLOYMENT.md`) |
| `test/` | Jest tests |
