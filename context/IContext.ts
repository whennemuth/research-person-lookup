import { IContext as ShibSpContext } from 'shibboleth-sp-at-edge';

/**
 * A landscape's context: the `shibboleth-sp-at-edge` construct's settings (stack id, account, region, tags, DNS,
 * origin, Shibboleth) plus this app's own. One file per landscape, `context/<landscape>.context.json`, git-ignored;
 * `context/example.context.json` holds placeholder values only.
 *
 * `ORIGIN.subdomain` is required here: the host the page and the API are served at.
 *
 * The stack is named `${STACK_ID}-${TAGS.Landscape}` (lib/StackName.ts), at most 25 characters.
 *
 * The context names secrets; it never holds their values. CDK grants the Lambdas read access to them and passes their
 * names, and the Lambdas read them when they start (src/services/ServiceSecret.ts, src/search/live/LiveConfig.ts).
 */
export type IContext = ShibSpContext & {
  /** The landscape's integration config secret, which the fargate stack owns: CDM's and Huron's endpoints */
  INTEGRATION_CONFIG?: IntegrationConfigSettings;
  /** The service's own secret: its signing and audit keys, and its own credentials laid over the integration's */
  SERVICE_SECRET?: ServiceSecretSettings;
  /** Whom the no-access page tells a user to ask (default: the service's Admins, by buPrincipal) */
  ACCESS_CONTACT?: string;
  /** The Lambdas' sizes and limits */
  LAMBDA?: LambdaSettings;
  /** The daily refresh of the org and role tables from Huron */
  REFRESH?: RefreshSettings;
  /** The API's per-token rate limit */
  RATE_LIMIT?: RateLimitSettings;
  /** The API's JWTs, issued by the token exchange */
  API_AUTH?: ApiAuthSettings;
};

export type IntegrationConfigSettings = {
  /**
   * The secret's name or complete ARN (default `huron-person-fargate-processor/integration/_config/<TAGS.Landscape>`,
   * the name the fargate stack gives it). A name is safer: the ARN's random suffix changes if the secret is replaced.
   */
  secret?: string;
  /** Its region (default: the ARN's, else REGION) */
  region?: string;
};

export type ServiceSecretSettings = {
  /**
   * The secret's name (default `<STACK_ID>/<TAGS.Landscape>/service`). It is made before the first deploy by the
   * LOOKUP_SERVICE_SECRET harness (src/services/ServiceSecret.ts), and outlives the stack.
   */
  secretName?: string;
};

export type FunctionSettings = {
  memorySizeMb?: number;
  timeoutSeconds?: number;
};

export type LambdaSettings = {
  /** The page and its /api routes (default 30 seconds). A search ends 5 seconds before its Lambda's time does */
  ui?: FunctionSettings;
  /**
   * The API, behind CloudFront without the sign-in, with reserved concurrency to cap the cost of a flood (default 60
   * seconds). CloudFront waits at most 60 seconds for either Lambda, whatever its timeout
   */
  api?: FunctionSettings & { reservedConcurrency?: number };
  /** The org and role refresh */
  refresh?: FunctionSettings;
};

export type RefreshSettings = {
  /** An EventBridge cron expression, in UTC (default `cron(0 9 * * ? *)`, early morning in Boston) */
  schedule?: string;
};

export type RateLimitSettings = {
  /** Requests a minute per API token, exchanges included (default 60) */
  requestsPerMinute?: number;
};

export type ApiAuthSettings = {
  /** How long an exchanged JWT lasts (default 60), never past its API token's own expiry */
  jwtLifetimeMinutes?: number;
};

export const DEFAULT_REQUESTS_PER_MINUTE = 60;
export const DEFAULT_JWT_LIFETIME_MINUTES = 60;
export const DEFAULT_REFRESH_SCHEDULE = 'cron(0 9 * * ? *)';
export const DEFAULT_API_RESERVED_CONCURRENCY = 10;

/** The fargate stack's name for a landscape's integration config secret (its lib/Secrets.ts integrationSecretName()) */
export const defaultIntegrationSecret = (landscape: string): string => `huron-person-fargate-processor/integration/_config/${landscape}`;

/** The service's own secret's name, by default */
export const defaultServiceSecretName = (context: Pick<IContext, 'STACK_ID' | 'TAGS'>): string =>
  `${context.STACK_ID}/${context.TAGS.Landscape}/service`;
