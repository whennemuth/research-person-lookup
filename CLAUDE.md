# research-person-lookup: project memory

A person lookup service over the BU CDM source API and Huron, storing no person data. How to run it, the layout and
the checks are in [README.md](README.md); read the section you need. Workspace-wide rules are in the workspace
`.claude/CLAUDE.md`.

## Rules

- **Never store identifiable person data** (names, emails, BUIDs, records) in a table, a log line or the audit trail:
  that is why this service exists. The audit masks such values with a keyed hash.
- **Build and check locally first.** Every feature runs on the local server (`npm run dev`) before any CDK resource
  exists for it. Each store and source gets an interface, an in-memory implementation and a DynamoDB (or real-API)
  one, chosen in `src/services/ServiceProvider.ts`.
- **Sample data never reaches a deployed app**: offline-only services go through `ServiceProvider.requireOffline()`,
  which refuses in Lambda. Sample people and users are cartoon characters, never real people.
- **Live sources are read-only**: `--sources live` may read a landscape's CDM and Huron, never write to them.
- **Copied files name their source** in their first comment (pi-status, the fargate dashboard): keep it accurate.
- **Never run `cdk deploy` without the user's go-ahead.**

## Gotchas

- **The stack name stays within 25 characters** (`lib/StackName.ts`): the Shibboleth construct names a bucket
  `<stack name>-context-config-<account>-<region>`. `STACK_ID` is `person-lookup`, not the project name.
- `context/*.json` is git-ignored but for `example.context.json` (placeholders: synth works, a deploy is refused).
- Directory-specific gotchas: [scripts/CLAUDE.md](scripts/CLAUDE.md).

## Related projects

- `../integration-huron-person`: CDM and Huron access (`ReadPeople`, `QueryBuilder`, `BuCdmPersonDataSource`,
  `DataMapper`, `AuthToken`), installed as a packed `.tgz` from the S3 package registry.
- `../integration-huron-person-fargate/dashboard`: the sign-in, roles, audit and Person lookup this project borrows
  from; `../integration-huron-person-fargate/lib/Tagging.ts`, the BU tagging to copy for the CDK stack.
- pi-status (github.com/whennemuth/pi-status): the local server, launcher and offline services were copied from it.
