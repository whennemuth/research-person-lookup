# Deploying a landscape

One stack per landscape, `res-admin-api-<landscape>` (`lib/ResearchAdminApiStack.ts`), plus the us-east-1
edge-lambda stack the Shibboleth construct adds (`lib/SignIn.ts`). Use `AWS_PROFILE=infnprd` for every command here.

## What the stack makes

| Piece | What |
|---|---|
| Tables | `<stack>-orgs`, `-roles`, `-access`, `-tokens` (`owner-index`), `-rate` (TTL), `-audit` (`actor-index`, TTL). Destroyed with the stack. |
| UI Lambda `<stack>-ui` | The page and its `/api` routes, on a Function URL only CloudFront may use (origin verification), behind CloudFront and the Shibboleth edge functions at `ORIGIN.subdomain`. |
| API Lambda `<stack>-api` | The token exchange and the API, at the same host: the distribution sends each version's paths (`/api/v1/*`) to its Function URL, also CloudFront's only, with no sign-in, no cache and HTTPS only (`lib/ApiBehaviors.ts`). Reserved concurrency (`LAMBDA.api.reservedConcurrency`, default 10). The API's URL, `https://<ORIGIN.subdomain>`, is the stack output `ApiUrl` and the SSM parameter `/res-admin-api/<landscape>/api-url`. |
| CloudFront distribution, DNS record | Made by the Shibboleth construct (`lib/SignIn.ts`), for the page and the API both, so the API needs no record or certificate of its own. |
| Refresh Lambda `<stack>-refresh` | Rewrites the org and role tables from Huron: daily (`REFRESH.schedule`, default `cron(0 9 * * ? *)`, UTC) and once after the stack is first created (asynchronously: a failure shows in its log, not as a failed deploy). |

CloudFront waits for an answer as long as the Lambda may take (`LAMBDA.ui.timeoutSeconds`, default 30, and
`LAMBDA.api.timeoutSeconds`, default 60) but at most 60 seconds, so a longer timeout gains a client nothing. A search ends
5 seconds before that (`SEARCH_TIME_LIMIT_SECONDS`, which the stack sets), whatever timeouts the integration config gives
CDM and Huron, so that a source that doesn't answer still gets the client a `502` and the search an audit entry.
Its access logs hold the paths requested: of the API's, only the token exchange's names anyone, the token's owner
(`/api/v1/token/<buPrincipal>`). A token travels in a header and a search in the body, so neither is in
them. The Lambdas' own logs (`/aws/lambda/<stack>-api`, `-ui` and `-refresh`, kept three months) hold each request made to
CDM and Huron, with the BUID, name or email searched for: give access to them accordingly.

## How configuration reaches the Lambdas

The context (`context/<landscape>.context.json`, typed by `context/IContext.ts`) holds every setting. Settings that
aren't secret become the Lambdas' environment variables. Secrets are **named** in the context, never copied: CDK
grants the Lambdas read access and passes the names, and each Lambda reads them on its first request.

| Secret | Owner | What | Context |
|---|---|---|---|
| The integration config secret | The fargate stack | CDM's and Huron's endpoints and the integration's credentials: a `Config` | `INTEGRATION_CONFIG.secret` (a name or complete ARN; default `huron-person-fargate-processor/integration/_config/<landscape>`) |
| The service's own secret | This service, made by a harness before the first deploy; outlives the stack | `apiJwtPrivateKey`, `apiJwtKid`, `auditHmacKey`, and optionally `huronPersonConfig`: a `Partial<Config>` laid over the integration config (the service's own credentials) | `SERVICE_SECRET.secretName` (default `res-admin-api/<landscape>/service`) |
| The Shibboleth secret | Shared by the apps under `research-test.bu.edu` (`research-test/shared/shibsp`), not the fargate dashboard's | The SAML service provider key, certificate and metadata, the JWT keys that sign the sign-in cookie, and the CloudFront challenge, which the edge functions use. Only its JWT **public** key is read, at synth, for the UI Lambda. | `SHIBBOLETH.secret.secretArn` |

So the config chain for the search is: the service's own credentials, then the integration config secret
(`src/search/live/LiveConfig.ts`). Rotating a token in either secret takes effect at each Lambda's next cold start,
with no redeploy. No secret value reaches a template or `cdk.out`.

## Before the first deploy

1. **The certificate** (once, for every landscape): an ACM certificate in **us-east-1** for
   `api.research-test.bu.edu` and `*.api.research-test.bu.edu`, validated by DNS in the `research-test.bu.edu` hosted
   zone (the dashboard's zone, which BU delegated from `bu.edu` to the account; this service needs no zone of its own).
   Both names ask for the same validation CNAME; leave it in place, as ACM renews with it. The dashboard's certificate
   (`*.person.huron.research-test.bu.edu`) doesn't cover these hosts. Request it as the dashboard's was (fargate
   `README.md`, "Dashboard DNS and Certificates"), tagged with the context's `TAGS` without `Landscape`. Its ARN goes in each context's `DNS.certificateARN`.
2. **The context**: copy `context/example.context.json` to `context/<landscape>.context.json` and set the real
   values: the account, `TAGS.Landscape`, `ORIGIN.subdomain` (`<landscape>.api.research-test.bu.edu`, required),
   `DNS`, and `SHIBBOLETH`. For a `research-test.bu.edu` host, `SHIBBOLETH.secret.secretArn` is the shared service
   provider secret `research-test/shared/shibsp` and `entityId` the `entityID` in its `sp-metadata` field
   (`wildcarded.research-test.bu.edu`); the IdP's `entryPoint`, `logoutUrl` and `idpCert` are the dashboard's (one
   IdP, `shib-test.bu.edu`). That entity ID's metadata registers no assertion consumer URLs: it relies on the IdP
   skipping that check for signed requests, and the service provider signs them. This app's cookie,
   `research-admin-api-auth`, keeps its sign-in apart from any other app's. Leave out `INTEGRATION_CONFIG` and
   `SERVICE_SECRET` to use the default names.
3. **The service's secret**, with the `LOOKUP_SERVICE_SECRET` harness (`src/services/ServiceSecret.ts`), in `.env`:

   ```env
   LOOKUP_SERVICE_SECRET_TASK=create
   LOOKUP_SERVICE_SECRET_LANDSCAPE=preview
   ```

   ```bash
   npx tsx src/services/ServiceSecret.ts
   ```

   It makes the signing key pair and the audit key, and refuses to replace a secret that exists (a new audit key
   would make new masks incomparable with old ones). `TASK=read` shows which fields are set, never their values.
   `TASK=set-config` with `LOOKUP_SERVICE_SECRET_CONFIG` (JSON, or a JSON file's path) sets the service's own
   credentials once it has them, for example a read-only Huron user:
   `{"dataTarget":{"endpointConfig":{"loginUserId":"...","externalToken":"..."}}}`.

## Synth, diff and deploy

```bash
npm run build                                       # the page's constants and a type-check
npx cdk synth -c landscape=preview                  # needs AWS: checks the secrets, the zone and the certificate
npx cdk diff -c landscape=preview
npx cdk deploy --all -c landscape=preview           # the landscape's stack and its edge-lambda stack
```

A synth of a landscape fails, before CloudFormation is asked anything, when the service's secret is missing or lacks
a key, or the integration config secret is missing or has no `dataSource` or `dataTarget` (`lib/SecretChecks.ts`).
Each deploy rotates the origin verification value, so the page's and the API's requests may briefly get 403 just after one.

The CloudFormation console's tree view shows `tables`, `lambdas` (`ui`, `api`, `refresh`), `shibboleth-sp-at-edge` and
`CDKMetadata` at its top level. `lib/ConsoleTree.ts` arranges it by changing only the path metadata the console reads.

## After the first deploy

1. **The first Admin**, with the `LOOKUP_ACCESS` harness (`src/authorization/AccessStore.ts`):

   ```env
   LOOKUP_ACCESS_TASK=set
   LOOKUP_ACCESS_LANDSCAPE=preview
   LOOKUP_ACCESS_PRINCIPAL=<your buPrincipal>
   LOOKUP_ACCESS_ROLES=Admin
   ```

   ```bash
   npx tsx src/authorization/AccessStore.ts
   ```

   It is also the way back in should the service lose every Admin (it doesn't apply the page's last-Admin rule).
2. **Sign in** at `https://<landscape>.api.research-test.bu.edu/`. Whether the IdP accepts the new
   host's assertion consumer URL is known only now (`shib-test.bu.edu` accepted the dashboard's
   `research-test.bu.edu` hosts with the SP entity ID unchanged).
3. **Check it** as the local server was checked: a search by BUID and by name, the picklists (filled by the first
   refresh; its log is `/aws/lambda/<stack>-refresh`), the audit trail.
4. **Check the API at the same host**, with a token issued on the page (curl examples: [API.md](API.md)):
   - the exchange answers a JWT and a search its people, with no sign-in page in between;
   - without a token, `https://<host>/api/v1/orgs` answers `401` as JSON, not a redirect to the IdP;
   - `http://<host>/api/v1/orgs` is refused with `403` and no redirect (send no token with this one);
   - the API Lambda's Function URL, asked directly, answers `403 ACCESS_DENIED`.

## Teardown

`npx cdk destroy --all -c landscape=<landscape>` deletes the tables, so the role assignments, the API tokens and the
audit trail with them; after a redeploy the first Admin is seeded again and clients need new tokens. The service's
secret is left, so the audit key carries over. The edge-lambda stack's replicated functions can take a while to be
deletable after the distribution goes.
