# Research person lookup

A service other applications call to find BU people by BUID, email, name, unit, person type or Huron role. It stores
no person data: each search asks the systems of record (the BU CDM source API and Huron's API) at request time. A
web page behind Shibboleth sign-in offers a showcase search, API token issuance and administration of the service's
users and roles.

Status: the project skeleton and the local server. The search, the pages, the API and the AWS resources are still to
come; until the CDK stack has resources, the app runs only locally.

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
- **Sources**: `--sources sample` (the default) searches fictional people. `--sources live --landscape <name>` will
  search a landscape's real CDM and Huron, read-only; it is refused until the search core is built.
- **No leftover servers**: on Windows, stopping `npm run dev` from outside (a backgrounded task, a closed terminal)
  can stop only the top of its process chain and leave the server on the port. The server stops itself when it sees
  a process above it go (`scripts/LauncherWatch.ts`), and a new launch stops an earlier copy of this app that still
  answers `/local/server-info` on the port, then takes the port (`scripts/StaleServer.ts`). Another program on the
  port is never stopped: the launch says so and exits.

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
| `src/services/` | `ServiceProvider` and the offline sample data |
| `scripts/` | The local launcher, its options and the local sign-in |
| `test/` | Jest tests |
