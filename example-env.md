# Example Environment Variables

Reference configuration for this project's test harnesses: copy the groups you need to a git-ignored `.env` and
replace the placeholders. Each harness reads its own prefixed group through `TestEnvironment('PREFIX')` from
`integration-core` (workspace skills `testenvironment-pattern`, `environment-variable-organization`).

The local server's settings are not here: they are in `scripts/LocalLaunch.env` (see
`scripts/LocalLaunch.env.example`).

```env
# Basic launch configuration settings for CDK and SDK operations.
AWS_PROFILE=infnprd
REGION=us-east-2

# ---------- Use these for src/search/live/LiveSearch.ts ---------- #
# sample (the sample people, no AWS) or live (a landscape's real CDM and Huron, read-only)
LOOKUP_SEARCH_SOURCES=sample
# The landscape live sources ask
LOOKUP_SEARCH_LANDSCAPE=preview
# The search: the JSON body the routes take
LOOKUP_SEARCH_REQUEST={"lastName":"Smith","personType":"student"}
# true: search as a caller allowed whole records
LOOKUP_SEARCH_FULL_RECORDS=false
# How many pages to follow
LOOKUP_SEARCH_PAGES=1
# true: print the people found (otherwise counts only)
LOOKUP_SEARCH_SHOW_PEOPLE=false
# Live sources without AWS: a config.json with the landscape's endpoints (else the landscape's config secret is read)
LOOKUP_SEARCH_INTEGRATION_CONFIG_PATH=../integration-huron-person/config/config.json
# The landscape's config secret, when not the fargate stack's huron-person-fargate-processor/integration/_config/<landscape>
# LOOKUP_SEARCH_INTEGRATION_SECRET_NAME=
# LOOKUP_SEARCH_INTEGRATION_SECRET_REGION=us-east-2

# ---------- Use these for src/lists/Refresh.ts ---------- #
# sample (the sample units and roles, no AWS) or live (a landscape's Huron, read-only)
LOOKUP_REFRESH_SOURCES=sample
# The landscape live sources read
LOOKUP_REFRESH_LANDSCAPE=preview
# memory (the default: the refresh runs into tables kept nowhere) or dynamodb (writes the tables named below)
LOOKUP_REFRESH_TARGET=memory
# For the dynamodb target: the org and role tables, and their region
# LOOKUP_REFRESH_ORGS_TABLE=person-lookup-preview-orgs
# LOOKUP_REFRESH_ROLES_TABLE=person-lookup-preview-roles
# LOOKUP_REFRESH_REGION=us-east-2
# Live sources: as LOOKUP_SEARCH's
LOOKUP_REFRESH_INTEGRATION_CONFIG_PATH=../integration-huron-person/config/config.json
# LOOKUP_REFRESH_INTEGRATION_SECRET_NAME=
# LOOKUP_REFRESH_INTEGRATION_SECRET_REGION=us-east-2

# Credentials laid over the config (shared, unprefixed: integration-huron-person's ConfigFromEnvironment reads them)
DATATARGET_ENDPOINTCONFIG_LOGIN_USERID=<huron user id>
DATATARGET_ENDPOINTCONFIG_EXTERNAL_TOKEN=<huron external token>
DATASOURCE_ENDPOINTCONFIG_PERSON_API_KEY=<cdm api key>
```
