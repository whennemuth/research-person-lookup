# Research person lookup

A service other applications call to find BU people by BUID, email, name, unit, person type or Huron role. It stores
no person data: each search asks the systems of record (the BU CDM source API and Huron's API) at request time. A
web page behind Shibboleth sign-in offers a showcase search, API token issuance and administration of the service's
users and roles.

Status: the local server and the search core. The pages, the API and the AWS resources are still to come; until the
CDK stack has resources, the app runs only locally.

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
  else to the UI handler (`src/handlers/UiHandler.ts`). Deployed they are two hosts: the UI behind CloudFront and the
  Shibboleth edge functions, the API on its own Function URL.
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
- **The search** answers `POST /api/search` (a JSON body of parameters) for any signed-in user with a role; ApiUser
  and Admin also get a person's whole record. The page doesn't use it yet.

Settings can also go in `scripts/LocalLaunch.env` (git-ignored; copy `LocalLaunch.env.example`); flags win over them.
`.claude/launch.json` names the server (`research-person-lookup-dev`) for the Claude desktop app's preview pane.

## The CDK app

One stack per landscape, `${STACK_ID}-${TAGS.Landscape}` (`person-lookup-<landscape>`), from
`context/<landscape>.context.json` (else `context/context.json`; both git-ignored). Without either, synth uses
`context/example.context.json`, whose placeholder values must never be deployed. The stack name is held to 25
characters (`lib/StackName.ts`): the Shibboleth construct names a bucket after it.

```bash
npx cdk synth -c landscape=staging
```

The stack is still empty.

## Units and roles

`src/lists/` keeps Huron's units and roles in two tables, so the search and the picklists never read Huron's whole
unit list on a request. The refresh (`Refresh.ts`) reads both lists, writes every entry, then deletes what it didn't
see; it changes nothing when a read fails, and refuses to empty a table or delete more than half of it. Deployed, a
refresh Lambda will run it daily and the other Lambdas read the tables again after an hour.

To try a refresh (counts only; `LOOKUP_REFRESH_SOURCES=live` reads a landscape's Huron):

```bash
npx tsx src/lists/Refresh.ts
```

## The search

`src/search/` decides which system to ask and how, with no Lambda or HTTP in it; both handlers will call it.

- **A BUID** goes to CDM first (a found person is answered as the sync would map them, through integration-huron-
  person's `DataMapper`), then to Huron by `sourceIdentifier`, then, if other parameters narrow it, rule 2.
- **Anything else** is one Huron search, every parameter `and`-ed. `HuronQuery.ts` writes it in Huron's filter syntax
  (no parentheses: and-groups joined by `or`, a unit distributed over its three unit fields and each role), and splits
  it over several requests when one would pass the CDN's URL limit; a cursor then pages through them in turn.
- **Responses**: one person as their display subset (plus the whole record for `fullRecords`), several as slim
  records a page at a time, up to a ceiling of 2,000.
- **Live sources never log a URL**: `src/search/live/` asks Huron and CDM through its own small clients, because
  integration-huron-person's log every request URL, and search URLs carry names and emails.

To try a search without the server (counts only, unless `LOOKUP_SEARCH_SHOW_PEOPLE=true`):

```bash
LOOKUP_SEARCH_REQUEST='{"lastName":"Bunny"}' npx tsx src/search/live/LiveSearch.ts
```

See `example-env.md` for its settings, live sources included.

## Check your work

- `npm run build`: type-check (`tsc`, no output files).
- `npm test`: the Jest tests.
- `npx cdk synth`: synthesize the stack.
- `npx cdk deploy` changes a real AWS account: never without the go-ahead.

## Layout

| Path | What |
|---|---|
| `bin/`, `lib/`, `context/` | The CDK app, the stack, the landscape contexts and their type (`IContext.ts`, over shibboleth-sp-at-edge's) |
| `src/handlers/` | The UI and API Lambda handlers |
| `src/platform/` | Pieces copied from pi-status (themselves mostly from the fargate dashboard), each naming its source in its first comment: claims verification, the principal, authentication, Lambda event types, the local server |
| `src/lists/` | The org and role tables (in memory and DynamoDB) and their refresh |
| `src/search/` | The search core: parameters, rules, Huron's filter syntax, responses; `live/` asks the real CDM and Huron |
| `src/services/` | `ServiceProvider`, and in `offline/` the sample users, people, units and roles and the stand-in sources |
| `scripts/` | The local launcher, its options and the local sign-in |
| `test/` | Jest tests |
