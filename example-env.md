# Example Environment Variables

Reference configuration for this project's test harnesses: copy the groups you need to a git-ignored `.env` and
replace the placeholders. Each harness reads its own prefixed group through `TestEnvironment('PREFIX')` from
`integration-core` (workspace skills `testenvironment-pattern`, `environment-variable-organization`).

The local server's settings are not here: they are in `scripts/LocalLaunch.env` (see
`scripts/LocalLaunch.env.example`).

No harness exists yet. The search core adds `LOOKUP_SEARCH` (a search against a real landscape's CDM and Huron), and
the org and role refresh adds `LOOKUP_REFRESH`.

```env
# Basic launch configuration settings for CDK and SDK operations.
AWS_PROFILE=infnprd
REGION=us-east-2
```
