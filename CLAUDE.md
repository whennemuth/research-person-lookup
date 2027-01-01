# research-admin-api: project memory

The Research admin API: a lookup service for research administration over the BU CDM source API and Huron, keeping no
copy of anyone's data. It finds people today and may take on other lookups, so keep what is only about people under
names and headings that say so, and don't announce a lookup nobody has decided on. How to run it, the layout and the
checks are in [README.md](README.md); read the section you need. Workspace-wide rules are in the workspace
`.claude/CLAUDE.md`.

## Rules

- **Never store identifiable person data** (names, emails, BUIDs, records) in a table or the audit trail: that is why
  this service exists. The audit masks such values with a keyed hash. The logs may name who was searched for (below).
- **Build and check locally first.** Every feature runs on the local server (`npm run dev`) before any CDK resource
  exists for it. Each store and source gets an interface, an in-memory implementation and a DynamoDB (or real-API)
  one, chosen in `src/services/ServiceProvider.ts`.
- **Sample data never reaches a deployed app**: offline-only services go through `ServiceProvider.requireOffline()`,
  which refuses in Lambda. Sample people and users are cartoon characters, never real people.
- **Live sources are read-only**: `--sources live` may read a landscape's CDM and Huron, never write to them.
- **Log each request to CDM and Huron, never a record or a credential.** `src/search/live/RequestLog.ts` logs its URL,
  status and time, so the logs (kept three months) can be searched for a BUID, name or email: the user's decision
  (2027-01-01), for troubleshooting, as in the person sync. A record never goes in: CDM's can hold birth date,
  citizenship and compensation. So `DataMapper` runs with the console off (it logs a whole record it can't map) and only
  the BUID and the error are logged, and the search keeps its own clients, as integration-huron-person's
  `ApiClientForJWT` logs part of a failed answer. Errors, which clients see, name the parameter or the
  source and its status, never a value.
- **Copied files name their source** in their first comment (pi-status, the fargate dashboard): keep it accurate.
- **The README describes the service, not its progress**: status (built, deployed, what's next) goes in
  `untracked/plan.md`.
- **Never run `cdk deploy` without the user's go-ahead.**
- **A change updates every document that describes what it changes**, in the same commit (the workspace rule). Here:

  | A change to | Update |
  |---|---|
  | The API's routes, parameters, answers, errors or limits | `src/api/v1/OpenApi.ts` (its descriptions and examples too, and `DOCUMENT_VERSION`), `docs/API.md`, README "API tokens and the API" and its diagram, `guides/api-user.md` |
  | How the API is versioned, or what its versions share | `src/api/README.md` |
  | The page's tabs, buttons or `/api` routes | The guides that name them, README "Run it locally" and "Roles and routes" (diagram and tables), the help text in `templates/` |
  | Roles, or what one can do | `guides/` (the role's, those above it, `overview.md`), README "Roles and routes", the specification's descriptions |
  | How a search works | README ("Finding people", "The people search"), `docs/API.md`, `guides/overview.md`, `guides/searcher.md`, the specification's descriptions |
  | The audit, tokens or retention | README, `guides/admin.md`, `guides/api-user.md`, `guides/overview.md` |
  | Settings, secrets, the stack | `docs/DEPLOYMENT.md`, `context/example.context.json`, `example-env.md`, `scripts/LocalLaunch.env.example`, README's variable tables |
  | Files or directories | README "Layout", and header comments that name them |

  A guide or template change needs `npm run build`.
- **A change clients of the API can see raises `DOCUMENT_VERSION`** (`src/api/v1/OpenApi.ts`) in the same change: patch
  for a fix or better wording, minor for an addition clients can ignore, major for anything that can break one, which
  includes finding different people for the same request. Say which part was raised and why, and **ask before a major**:
  it means a new version, not an edit to v1. `package.json`'s version is separate, raised once per release. The table of
  cases, and why versions are adapters over the core: [src/api/README.md](src/api/README.md).

## Gotchas

- **The stack name stays within 25 characters** (`lib/StackName.ts`): the Shibboleth construct names a bucket
  `<stack name>-context-config-<account>-<region>`. `STACK_ID` is `res-admin-api`, as the project's name
  (`research-admin-api`) is too long.
- **Never move or rename a construct to tidy the CloudFormation console's tree**: its logical id would change, and a
  deploy would replace it (or fail, as the tables, Lambdas and log groups have fixed names). `lib/ConsoleTree.ts` sets
  where each resource shows; give a new one a place there (`test/ConsoleTree.test.ts` fails on a new top-level group).
- `context/*.json` is git-ignored but for `example.context.json` (placeholders: synth works, a deploy is refused).
- **CDM answers a BUID it doesn't know with an empty record** of that `personid`: `holdsPerson()` in
  `src/search/live/LiveSources.ts` treats it as not found.
- **Huron's filter syntax is written in one place**, `src/search/HuronQuery.ts`: no parentheses, a filter's `and`/`or`
  joins it to the next, `and` binds tighter. Build searches as and-groups and let it write and split them. Four
  traps: `includeInactive` is a setting Huron removes along with its `and`/`or` (so it goes first in a group); a request
  that names a unit field twice is refused with a 400; of an `in` list of unit HRNs Huron counts only the last (so units
  are listed by `organization.id`); and it sorts priorities as text (so they all have three digits). Only the second
  gives an error: the others answer with the wrong people.
- **The refresh refuses to delete more than half of a table** (`src/lists/Refresh.ts`), so a short read from Huron
  can't empty the picklists; a real reorganization that large is run by hand with a higher `maxDeleteShare`.
- **The sample CDM records must read to `DataMapper` as real ones do** (`src/services/offline/SamplePeople.ts`,
  trimmed from integration-huron-person's `bugs.json`): a new huron-person package can change what the mapper reads,
  as when it began taking only a University email from `PersonRegistryVDS`. That package is republished at the same
  version, so `npm ci` then fails its integrity check: pin the hash fargate's `package-lock.json` has.
- **The Huron stand-in** (`src/services/offline/OfflineSources.ts`) copies Huron's behavior as measured, reading the
  filters as sent; when live Huron disagrees, fix the stand-in too. Check a new query shape against live Huron.
- **The page's script and styles lose only whole-line comments** when inlined (`src/templates/Compact.ts`): a `//`
  after code stays, unlike the dashboard's minifier. Run `npm run build` after changing `templates/`; a test fails
  while `src/templates/TemplateConstants.ts` is out of date. `templates/*.js` is un-ignored in `.gitignore` (the repo
  ignores `*.js` as compiled output).
- **The page's controls are styled by element and a few shared classes** (`templates/page.css`): `.card` for a panel,
  `button.primary` for a form's one main action, `button.danger` for one that removes or revokes, `.fields` for labels
  over controls, and in `page.js` `badge()` for a state and `say()` for a notice. Use these and the `:root` colors, not
  new ones. A tab needs an `icon-<id>` symbol in `page.mustache`.
- **On a phone a `table.assignments` row is a block** (`templates/page.css`, under 40rem): `page.js` labels each cell
  with its column's `<th>`, so such a table needs a heading per column (empty only over buttons, in a
  `td.actions`), and a message row a single `colspan` cell. Up to 64rem the tab column is a menu. Check a page change
  at the mobile size too, and a wide table just above 64rem, where the column leaves it the least room.
- **The role guides are `guides/*.md`** (the Your role tab), built into `TemplateConstants.ts` with the templates:
  run `npm run build` after changing one. Their conventions are in [guides/CLAUDE.md](guides/CLAUDE.md). The page loads Mermaid and Swagger UI from jsDelivr; a Content-Security-Policy
  added later must allow both. Swagger UI's files carry integrity hashes in `page.js`: a new version needs new ones.
- **Every `/api` route needs a mapping in `src/authorization/Gate.ts`**: an unmapped one is refused for everyone.
  `/api/v1/*` is the API handler's and passes no gate: each version's routes name their own actions
  (`src/api/v1/V1.ts`), and `src/handlers/ApiHandler.ts` checks them.
- **Send JSON with `JSON_HEADERS`** (`src/handlers/ResponseHeaders.ts`), never a bare `application/json`: the Shibboleth
  construct's viewer-response function turns exactly that into `text/html`, so a browser opening the route would run
  markup in it. `test/LocalServer.test.ts` passes every GET route through that function.
- **The API checks a JWT without reading a table**, so a revoked token's JWTs work until they expire (at most
  `API_JWT_LIFETIME_MINUTES`); the exchange is where a token is checked.
- **The exchange answers in Huron's shape** (`GET /api/v1/token/{userId}`, the JWT as plain text) so
  integration-huron-person's `AuthToken` works against it: a test drives `AuthToken` over HTTP, keep it passing.
- **The audit masks what identifies a person** (`AUDITED` in `src/api/v1/PeopleSearch.ts`): a new search parameter
  doesn't compile until it is given a rule there, `mask` if it identifies someone, and an unknown one is kept by name
  only. Never rename a `MaskedFact` (`src/audit/Audit.ts`): it is hashed into the masks. Recording never fails a
  request. Audit tests check that no searched value reaches the trail: keep them.
- **`src/api/v1/OpenApi.ts` is the API's specification** (the page's API tab): change it with the API's routes,
  parameters, answers or errors. The build and `test/api/v1/OpenApi.test.ts` catch most drift, but not its prose.
  `docs/API.md` is the client developers' guide: how to get access and how a search works, never the parameters or
  codes again.
- **A search must end before its Lambda does** (`limits.timeMs` in `src/search/SearchService.ts`): a stopped Lambda gives
  the client CloudFront's bare 504 and leaves no audit entry. The landscapes' configs allow CDM minutes, for the sync, so
  every call to a source goes through `ask()`, which applies the search's deadline.
- **The search core never learns which version is asking** (`src/search/`): a version that must behave differently sets
  a named option of `SearchOptions`, required so that every version states its choice. `test/api/Boundaries.test.ts`
  fails on an import that crosses the lines.
- **A failure in `test/api/v1/` means version 1's clients would see a difference**: don't save the answers again
  (`RECORD_CONTRACT`) to make it pass unless the change is meant and breaks no client, and tell the user what changed.
  `ReleasedOpenApi.json` is saved again (`RECORD_RELEASE`) only at a release.
- **Never keep or log an API token's secret**: only its SHA-256 hash is stored, and the token is answered once.
- **The context names secrets, never their values**: no key or credential in a template, a Lambda's environment or
  `cdk.out`. The Lambdas read the service's secret and the integration config secret when they start
  (`ServiceProvider.load()`, which every handler awaits first: a new handler must too). How configuration reaches the
  Lambdas: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **The service's secret is made by its harness before a landscape's first deploy and outlives the stack**; `create`
  never replaces it, since a new audit key makes new masks incomparable with old ones.
- **The page and the API share one host, and both Lambdas answer only through CloudFront** (origin verification, first in
  each handler). `lib/ApiBehaviors.ts` sends each version's paths to the API without the sign-in, over HTTPS only: never
  give those behaviors the edge functions, a cache or a redirect from HTTP. `API_URL` is that host, and the JWTs' issuer
  and audience, so a landscape with a new host name refuses the JWTs of the old one.
- **A landscape's synth needs AWS** (the secret checks, the JWT public key, the Shibboleth construct's checks); the
  example context's doesn't, and leaves the sign-in out. The CDK tests skip bundling (`aws:cdk:bundling-stacks`).
- Locally, the JWT signing key is made at start-up and tokens live in memory: a restart forgets both.
- Directory-specific gotchas: [scripts/CLAUDE.md](scripts/CLAUDE.md), [guides/CLAUDE.md](guides/CLAUDE.md).

## Related projects

- `../integration-huron-person`: the config chain (`ConfigManager`), Huron's token exchange (`AuthToken`), the sync's
  mapping (`DataMapper`, current terms) and Huron's types, installed as a packed `.tgz` from the S3 package registry.
  The search doesn't use its request clients (Rules).
- `../integration-huron-person-fargate/dashboard`: the sign-in, roles, audit and Person lookup this project borrows
  from; `../integration-huron-person-fargate/lib/Tagging.ts`, the BU tagging copied to `lib/Tagging.ts`;
  its `lib/SingletonPlacement.ts`, whose names for CDK's helpers `lib/ConsoleTree.ts` uses. The fargate
  stack owns each landscape's integration config secret, which this service reads by name.
- pi-status (github.com/whennemuth/pi-status): the local server, launcher and offline services were copied from it.
