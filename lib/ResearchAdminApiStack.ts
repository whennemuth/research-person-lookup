import { ArnFormat, CfnOutput, Duration, Fn, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import { OriginProtocolPolicy } from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, HttpOriginProps } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AttributeType, BillingMode, ProjectionType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { FunctionUrl, FunctionUrlAuthType, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { InvocationType, Trigger } from 'aws-cdk-lib/triggers';
import { Construct } from 'constructs';
import { randomBytes } from 'crypto';
import { join } from 'path';
import {
  DEFAULT_API_RESERVED_CONCURRENCY, DEFAULT_JWT_LIFETIME_MINUTES, DEFAULT_REFRESH_SCHEDULE, DEFAULT_REQUESTS_PER_MINUTE,
  FunctionSettings, IContext, defaultIntegrationSecret, defaultServiceSecretName
} from '../context/IContext';
import { OWNER_INDEX } from '../src/api/ApiTokens';
import { ACTOR_INDEX } from '../src/audit/AuditStore';
import { ORG_KEY, ROLE_KEY } from '../src/lists/ListStores';
import { FunctionKind, TableKind, apiUrlParameterName, functionName, tableName } from './ResourceNames';

/** The longest CloudFront waits for an origin's answer without a quota increase */
const CLOUDFRONT_MAX_WAIT_SECONDS = 60;
/** A search ends this long before its Lambda must have answered: time for a cold start, the audit entry and the answer */
const SEARCH_MARGIN_SECONDS = 5;

export type ResearchAdminApiStackProps = StackProps & {
  context: IContext;
  /**
   * The sign-in's JWT public key (PEM), read at synth from the Shibboleth secret (lib/SignIn.ts): the UI Lambda
   * verifies sign-in tokens with it. Without it no one is signed in (CDK tests leave it out).
   */
  jwtPublicKey?: string;
  /** The JWT cookie the edge functions set and the UI Lambda reads (lib/SignIn.ts) */
  authCookieName?: string;
};

/** A secret named in the context: what the Lambdas are told, and what IAM grants */
export type SecretReference = { nameOrArn: string; region: string; grantArn: string };

/**
 * One landscape's stack, but for the sign-in (lib/SignIn.ts adds the Shibboleth construct, its CloudFront distribution
 * and host name, which need AWS at synth, and sends the API's paths there to the API: lib/ApiBehaviors.ts):
 * - the tables: orgs, roles, access, tokens (with its owner index), rate (TTL), audit (actor index, TTL);
 * - the UI Lambda and the API Lambda (with reserved concurrency), each on a Function URL that only CloudFront may use
 *   (origin verification), and their CloudFront origins. Both answer at the host the context names (ORIGIN.subdomain);
 * - the API's URL, at that host, in SSM and an output;
 * - the refresh Lambda, its daily schedule, and one refresh run after the stack is first created.
 *
 * Secrets are named, never read: the landscape's integration config secret (the fargate stack's: endpoints) and the
 * service's own (its keys and credentials, made by the LOOKUP_SERVICE_SECRET harness before the first deploy). The
 * Lambdas are granted read access and read them when they start, so no secret value reaches a template.
 */
export class ResearchAdminApiStack extends Stack {
  readonly context: IContext;
  readonly tables: Record<TableKind, Table>;
  readonly functions: Record<FunctionKind, NodejsFunction>;
  readonly uiFunctionUrl: FunctionUrl;
  readonly apiFunctionUrl: FunctionUrl;
  /** The UI's and the API's origins for CloudFront, sending the origin verification header */
  readonly uiOrigin: HttpOrigin;
  readonly apiOrigin: HttpOrigin;
  /** Where clients find the API: the page's host. It is the JWTs' issuer and audience, so it must not change */
  readonly apiUrl: string;
  readonly integrationSecret: SecretReference;
  readonly serviceSecret: SecretReference;

  constructor(scope: Construct, id: string, props: ResearchAdminApiStackProps) {
    super(scope, id, props);
    const { context, jwtPublicKey, authCookieName } = props;
    this.context = context;
    const { STACK_ID, REGION, TAGS: { Landscape }, LAMBDA = {}, RATE_LIMIT, API_AUTH, REFRESH, ACCESS_CONTACT } = context;

    if (!context.ORIGIN?.subdomain) {
      throw new Error('The context needs ORIGIN.subdomain: the host name the page and the API are served at');
    }
    this.apiUrl = `https://${context.ORIGIN.subdomain}`;
    const appAuthorization = `${context.ORIGIN.appAuthorization ?? true}`;

    this.integrationSecret = this.secretReference(context.INTEGRATION_CONFIG?.secret || defaultIntegrationSecret(Landscape),
      context.INTEGRATION_CONFIG?.region || REGION);
    this.serviceSecret = this.secretReference(context.SERVICE_SECRET?.secretName || defaultServiceSecretName(context), REGION);

    this.tables = this.makeTables();
    const t = this.tables;

    // What every Lambda is told: the landscape, and the two secrets by name
    const common = {
      LANDSCAPE: Landscape,
      SERVICE_SECRET_NAME: this.serviceSecret.nameOrArn,
      SERVICE_SECRET_REGION: this.serviceSecret.region,
      INTEGRATION_SECRET_NAME: this.integrationSecret.nameOrArn,
      INTEGRATION_SECRET_REGION: this.integrationSecret.region,
      ORGS_TABLE: t.orgs.tableName,
      ROLES_TABLE: t.roles.tableName
    };

    // Both web Lambdas answer only what comes through CloudFront. The origin verification value is made at each synth,
    // so each deploy rotates it in the Lambdas' environment and CloudFront's origin headers together (requests may
    // briefly get 403 while they catch up).
    const originVerifySecret = `cf-origin-verify-${randomBytes(32).toString('base64url')}`;

    // How long each web Lambda has to answer, and CloudFront waits for it
    const [apiSeconds, uiSeconds] = [LAMBDA.api?.timeoutSeconds ?? 60, LAMBDA.ui?.timeoutSeconds ?? 30]
      .map(seconds => Math.min(seconds, CLOUDFRONT_MAX_WAIT_SECONDS));
    const searchLimit = (seconds: number): string => `${Math.max(1, seconds - SEARCH_MARGIN_SECONDS)}`;

    // The API: the token exchange and /api/v1/*
    const api = this.makeFunction('api', 'ApiHandler.ts', LAMBDA.api, { timeoutSeconds: 60, memorySizeMb: 1024 }, {
      ...common,
      API_URL: this.apiUrl,
      ORIGIN_VERIFY_SECRET: originVerifySecret,
      ACCESS_TABLE: t.access.tableName,
      TOKENS_TABLE: t.tokens.tableName,
      RATE_TABLE: t.rate.tableName,
      AUDIT_TABLE: t.audit.tableName,
      SEARCH_TIME_LIMIT_SECONDS: searchLimit(apiSeconds),
      RATE_LIMIT_PER_MINUTE: `${RATE_LIMIT?.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE}`,
      API_JWT_LIFETIME_MINUTES: `${API_AUTH?.jwtLifetimeMinutes ?? DEFAULT_JWT_LIFETIME_MINUTES}`
    }, LAMBDA.api?.reservedConcurrency ?? DEFAULT_API_RESERVED_CONCURRENCY);
    // Authenticated by its own tokens; server to server, so no CORS
    this.apiFunctionUrl = api.addFunctionUrl({ authType: FunctionUrlAuthType.NONE });
    this.apiOrigin = this.originOf(this.apiFunctionUrl, {
      readTimeout: Duration.seconds(apiSeconds),
      customHeaders: { 'X-Origin-Verify': originVerifySecret }
    });

    // The UI: the page and its /api routes
    const ui = this.makeFunction('ui', 'UiHandler.ts', LAMBDA.ui, { timeoutSeconds: 30, memorySizeMb: 1024 }, {
      ...common,
      ACCESS_TABLE: t.access.tableName,
      TOKENS_TABLE: t.tokens.tableName,
      AUDIT_TABLE: t.audit.tableName,
      SEARCH_TIME_LIMIT_SECONDS: searchLimit(uiSeconds),
      API_URL: this.apiUrl,
      ORIGIN_VERIFY_SECRET: originVerifySecret,
      APP_AUTHORIZATION: appAuthorization,
      APP_LOGIN_HEADER: context.APP_LOGIN_HEADER,
      APP_LOGOUT_HEADER: context.APP_LOGOUT_HEADER,
      ...(authCookieName && { AUTH_COOKIE_NAME: authCookieName }),
      ...(jwtPublicKey && { JWT_PUBLIC_KEY: jwtPublicKey }),
      ...(ACCESS_CONTACT && { ACCESS_CONTACT })
    });
    this.uiFunctionUrl = ui.addFunctionUrl({ authType: FunctionUrlAuthType.NONE });
    this.uiOrigin = this.originOf(this.uiFunctionUrl, {
      readTimeout: Duration.seconds(uiSeconds),
      customHeaders: { 'X-Origin-Verify': originVerifySecret, APP_AUTHORIZATION: appAuthorization }
    });

    // The refresh: daily, and once after the stack is first created (asynchronously, so a failure shows in its log
    // rather than rolling back the deploy)
    const refresh = this.makeFunction('refresh', 'RefreshHandler.ts', LAMBDA.refresh, { timeoutSeconds: 300, memorySizeMb: 1024 }, common);
    new Rule(this, 'refresh-schedule', {
      ruleName: `${functionName(this.stackName, 'refresh')}-daily`,
      description: 'Refreshes the org and role tables from Huron',
      schedule: Schedule.expression(REFRESH?.schedule || DEFAULT_REFRESH_SCHEDULE),
      targets: [new LambdaFunction(refresh, { retryAttempts: 2 })]
    });
    new Trigger(this, 'first-refresh', {
      handler: refresh,
      invocationType: InvocationType.EVENT,
      executeOnHandlerChange: false
    });

    this.functions = { ui, api, refresh };

    // What each reads and writes
    for (const fn of [ui, api, refresh]) {
      this.grantSecretRead(fn, this.integrationSecret);
      this.grantSecretRead(fn, this.serviceSecret);
    }
    t.orgs.grantReadData(ui);
    t.roles.grantReadData(ui);
    t.access.grantReadWriteData(ui);
    t.tokens.grantReadWriteData(ui);
    t.audit.grantReadWriteData(ui);

    t.orgs.grantReadData(api);
    t.roles.grantReadData(api);
    t.access.grantReadData(api);
    t.tokens.grantReadWriteData(api);
    t.rate.grantReadWriteData(api);
    t.audit.grantWriteData(api);

    t.orgs.grantReadWriteData(refresh);
    t.roles.grantReadWriteData(refresh);

    // The API's address, for clients
    new StringParameter(this, 'api-url', {
      parameterName: apiUrlParameterName(STACK_ID, Landscape),
      stringValue: this.apiUrl,
      description: `The Research admin API's URL (${Landscape})`
    });
    new CfnOutput(this, 'ApiUrl', { value: this.apiUrl, description: 'The API (docs/API.md)' });
    new CfnOutput(this, 'PageUrl', { value: `https://${context.ORIGIN.subdomain}/`, description: 'The page' });
  }

  /** A Function URL as a CloudFront origin */
  private originOf(functionUrl: FunctionUrl, props: HttpOriginProps): HttpOrigin {
    return new HttpOrigin(Fn.select(2, Fn.split('/', functionUrl.url)), {
      protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY, httpsPort: 443, ...props
    });
  }

  /** A secret's name or ARN, its region, and the ARN IAM grants (a name matches the six-character suffix) */
  private secretReference(nameOrArn: string, region: string): SecretReference {
    if (nameOrArn.startsWith('arn:')) {
      return { nameOrArn, region: nameOrArn.split(':')[3] || region, grantArn: nameOrArn };
    }
    return {
      nameOrArn,
      region,
      grantArn: this.formatArn({ service: 'secretsmanager', region, resource: 'secret', resourceName: `${nameOrArn}-??????`, arnFormat: ArnFormat.COLON_RESOURCE_NAME })
    };
  }

  private grantSecretRead(fn: NodejsFunction, secret: SecretReference): void {
    fn.addToRolePolicy(new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [secret.grantArn]
    }));
  }

  /**
   * The tables, named `<stack name>-<kind>`. Destroyed with the stack, as the dashboard's are: a teardown loses the
   * role assignments, the API tokens and the audit trail, and the first Admin is seeded again after a redeploy.
   */
  private makeTables(): Record<TableKind, Table> {
    const make = (kind: TableKind, partitionKey: string, extra: { sortKey?: string; ttl?: boolean } = {}): Table => new Table(this, `${kind}-table`, {
      tableName: tableName(this.stackName, kind),
      partitionKey: { name: partitionKey, type: AttributeType.STRING },
      ...(extra.sortKey && { sortKey: { name: extra.sortKey, type: AttributeType.STRING } }),
      ...(extra.ttl && { timeToLiveAttribute: 'expiresAt' }),
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY
    });
    const tables: Record<TableKind, Table> = {
      orgs: make('orgs', ORG_KEY),
      roles: make('roles', ROLE_KEY),
      // src/authorization/AccessStore.ts
      access: make('access', 'principal'),
      // src/api/ApiTokens.ts
      tokens: make('tokens', 'tokenId'),
      // src/api/RateLimit.ts: one item a token a minute
      rate: make('rate', 'key', { ttl: true }),
      // src/audit/AuditStore.ts
      audit: make('audit', 'pk', { sortKey: 'sk', ttl: true })
    };
    tables.tokens.addGlobalSecondaryIndex({
      indexName: OWNER_INDEX,
      partitionKey: { name: 'owner', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL
    });
    tables.audit.addGlobalSecondaryIndex({
      indexName: ACTOR_INDEX,
      partitionKey: { name: 'actor', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL
    });
    return tables;
  }

  private makeFunction(
    kind: FunctionKind, entry: string, settings: FunctionSettings | undefined, defaults: Required<FunctionSettings>,
    environment: Record<string, string>, reservedConcurrency?: number
  ): NodejsFunction {
    const name = functionName(this.stackName, kind);
    return new NodejsFunction(this, `${kind}-function`, {
      functionName: name,
      entry: join(__dirname, '../src/handlers', entry),
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      memorySize: settings?.memorySizeMb ?? defaults.memorySizeMb,
      timeout: Duration.seconds(settings?.timeoutSeconds ?? defaults.timeoutSeconds),
      environment,
      ...(reservedConcurrency !== undefined && { reservedConcurrentExecutions: reservedConcurrency }),
      // These hold the BUIDs, names and emails searched for (the URLs of requests to CDM and Huron), never a record
      logGroup: new LogGroup(this, `${kind}-logs`, {
        logGroupName: `/aws/lambda/${name}`,
        retention: RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY
      }),
      bundling: { externalModules: ['@aws-sdk/*'] }
    });
  }
}
