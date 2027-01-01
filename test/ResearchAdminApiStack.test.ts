import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Distribution, LambdaEdgeEventType, ViewerProtocolPolicy, experimental } from 'aws-cdk-lib/aws-cloudfront';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { IContext } from '../context/IContext';
import { loadContext } from '../context/loadContext';
import { addApiBehaviors } from '../lib/ApiBehaviors';
import { ResearchAdminApiStack } from '../lib/ResearchAdminApiStack';
import { MAX_STACK_NAME_LENGTH, stackName } from '../lib/StackName';
import { AUTH_COOKIE_NAME, signInContext } from '../lib/SignIn';
import { BU_NameTagAspect, TaggingAspect } from '../lib/Tagging';

/**
 * The stack without its sign-in (lib/SignIn.ts needs AWS at synth), from the example context, with bundling skipped so
 * each synth takes a moment rather than esbuild's seconds.
 */
const newStack = (overrides: Partial<IContext> = {}, props: { jwtPublicKey?: string } = {}): ResearchAdminApiStack => {
  const context = signInContext({ ...loadContext('no-such-landscape').context, ...overrides });
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new ResearchAdminApiStack(app, stackName(context), {
    context, env: { account: context.ACCOUNT, region: context.REGION }, authCookieName: context.SHIBBOLETH.cookieName, ...props
  });
  const tags = Object.fromEntries(Object.entries(context.TAGS).filter(([, value]) => value)) as { [key: string]: string };
  new TaggingAspect(stack, tags).applyTags({ aspect: new BU_NameTagAspect(tags) });
  return stack;
};

const synth = (...how: Parameters<typeof newStack>): { stack: ResearchAdminApiStack; template: Template } => {
  const stack = newStack(...how);
  return { stack, template: Template.fromStack(stack) };
};

const environmentOf = (template: Template, functionName: string): Record<string, unknown> => {
  const functions = template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: functionName } });
  return Object.values(functions)[0].Properties.Environment.Variables;
};

/** Every IAM statement on the role of the named function */
const statementsOf = (template: Template, stack: ResearchAdminApiStack, kind: 'ui' | 'api' | 'refresh'): any[] => {
  const roleId = stack.getLogicalId(stack.functions[kind].role!.node.defaultChild as cdk.CfnElement);
  return Object.values(template.findResources('AWS::IAM::Policy'))
    .filter(policy => policy.Properties.Roles.some((role: any) => role.Ref === roleId))
    .flatMap(policy => policy.Properties.PolicyDocument.Statement);
};

const actionsOn = (statements: any[], tableLogicalId: string): string[] => statements
  .filter(statement => JSON.stringify(statement.Resource).includes(tableLogicalId))
  .flatMap(statement => [statement.Action].flat());

describe('the CDK app', () => {
  it('falls back to the example context when a landscape has no context file', () => {
    const { context, example } = loadContext('no-such-landscape');
    expect(example).toBe(true);
    expect(context.STACK_ID).toBe('res-admin-api');
  });

  it('keeps stack names within what the Shibboleth construct\'s bucket name allows', () => {
    const tags = { Service: 's', Function: 'f' };
    expect(stackName({ STACK_ID: 'res-admin-api', TAGS: { ...tags, Landscape: 'migration' } })).toBe('res-admin-api-migration');
    expect(stackName({ STACK_ID: 'res-admin-api', TAGS: { ...tags, Landscape: 'abcdefghijk' } })).toHaveLength(MAX_STACK_NAME_LENGTH);
    expect(() => stackName({ STACK_ID: 'research-admin-api', TAGS: { ...tags, Landscape: 'preview' } })).toThrow(/26 characters/);
  });
});

describe('a landscape\'s stack', () => {
  const { stack, template } = synth({}, { jwtPublicKey: '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----' });

  it('has the six tables the stores expect, named by the stack', () => {
    template.resourceCountIs('AWS::DynamoDB::Table', 6);
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-orgs', KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }]
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-roles', KeySchema: [{ AttributeName: 'hrn', KeyType: 'HASH' }]
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-access', KeySchema: [{ AttributeName: 'principal', KeyType: 'HASH' }]
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-tokens',
      KeySchema: [{ AttributeName: 'tokenId', KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [Match.objectLike({ IndexName: 'owner-index', KeySchema: [{ AttributeName: 'owner', KeyType: 'HASH' }] })]
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-rate',
      KeySchema: [{ AttributeName: 'key', KeyType: 'HASH' }],
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true }
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'res-admin-api-example-audit',
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
      GlobalSecondaryIndexes: [Match.objectLike({
        IndexName: 'actor-index', KeySchema: [{ AttributeName: 'actor', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }]
      })]
    });
  });

  it('puts both Lambdas on Function URLs, the API with reserved concurrency', () => {
    template.resourceCountIs('AWS::Lambda::Url', 2);
    template.allResourcesProperties('AWS::Lambda::Url', { AuthType: 'NONE' });
    template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'res-admin-api-example-api', ReservedConcurrentExecutions: 10 });
    template.hasResourceProperties('AWS::SSM::Parameter', { Name: '/res-admin-api/example/api-url', Value: 'https://example.api.research-test.bu.edu' });
    template.hasOutput('ApiUrl', { Value: 'https://example.api.research-test.bu.edu' });
  });

  it('names the secrets to the Lambdas, and never holds a key', () => {
    for (const kind of ['ui', 'api', 'refresh']) {
      const environment = environmentOf(template, `res-admin-api-example-${kind}`);
      expect(environment).toMatchObject({
        SERVICE_SECRET_NAME: 'res-admin-api/example/service',
        INTEGRATION_SECRET_NAME: 'huron-person-fargate-processor/integration/_config/example',
        LANDSCAPE: 'example'
      });
      for (const name of ['API_JWT_PRIVATE_KEY', 'AUDIT_HMAC_KEY', 'LOCAL_OFFLINE', 'LOOKUP_SOURCES']) {
        expect(environment).not.toHaveProperty(name);
      }
    }
    expect(JSON.stringify(template.toJSON())).not.toMatch(/PRIVATE KEY/);
  });

  it('tells both web Lambdas the API\'s URL, at the page\'s host, and what CloudFront sends to be let in', () => {
    const [ui, api] = ['ui', 'api'].map(kind => environmentOf(template, `res-admin-api-example-${kind}`));
    expect([ui.API_URL, api.API_URL]).toEqual(Array(2).fill('https://example.api.research-test.bu.edu'));
    expect(api.ORIGIN_VERIFY_SECRET).toMatch(/^cf-origin-verify-.{43}$/);
    expect(ui.ORIGIN_VERIFY_SECRET).toBe(api.ORIGIN_VERIFY_SECRET);
  });

  it('gives the UI what the sign-in needs', () => {
    const environment = environmentOf(template, 'res-admin-api-example-ui');
    expect(environment).toMatchObject({
      AUTH_COOKIE_NAME: AUTH_COOKIE_NAME, APP_LOGIN_HEADER: 'SHIB-HANDLER', APP_LOGOUT_HEADER: 'SHIB-IDP-LOGOUT', APP_AUTHORIZATION: 'true',
      JWT_PUBLIC_KEY: expect.stringContaining('PUBLIC KEY'), ORIGIN_VERIFY_SECRET: expect.stringMatching(/^cf-origin-verify-/)
    });
  });

  it('grants each Lambda the secrets by name, and only the tables it uses', () => {
    const secretArn = (name: string) => expect.stringContaining(`:secret:${name}-??????`);
    for (const kind of ['ui', 'api', 'refresh'] as const) {
      const statements = statementsOf(template, stack, kind);
      const secretResources = statements.filter(s => [s.Action].flat().includes('secretsmanager:GetSecretValue')).map(s => JSON.stringify(s.Resource));
      expect(secretResources).toEqual(expect.arrayContaining([
        secretArn('huron-person-fargate-processor/integration/_config/example'), secretArn('res-admin-api/example/service')
      ]));
      expect(statements.flatMap(s => [s.Action].flat())).not.toContain('secretsmanager:PutSecretValue');
    }
    const id = (kind: string) => stack.getLogicalId(stack.tables[kind as keyof typeof stack.tables].node.defaultChild as cdk.CfnElement);
    const ui = statementsOf(template, stack, 'ui');
    const api = statementsOf(template, stack, 'api');
    const refresh = statementsOf(template, stack, 'refresh');
    expect(actionsOn(ui, id('rate'))).toEqual([]);
    expect(actionsOn(ui, id('orgs'))).not.toContain('dynamodb:PutItem');
    expect(actionsOn(api, id('access'))).not.toContain('dynamodb:PutItem');
    expect(actionsOn(api, id('rate'))).toContain('dynamodb:UpdateItem');
    expect(actionsOn(api, id('audit'))).toContain('dynamodb:PutItem');
    expect(actionsOn(api, id('audit'))).not.toContain('dynamodb:Query');
    expect(actionsOn(refresh, id('orgs'))).toEqual(expect.arrayContaining(['dynamodb:BatchWriteItem', 'dynamodb:Scan']));
    for (const kind of ['access', 'tokens', 'rate', 'audit']) {
      expect(actionsOn(refresh, id(kind))).toEqual([]);
    }
  });

  it('refreshes the lists daily, and once when first created', () => {
    template.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'cron(0 9 * * ? *)' });
    template.resourceCountIs('Custom::Trigger', 1);
    template.hasResourceProperties('Custom::Trigger', { InvocationType: 'Event' });
  });

  it('tags its resources, with a Name on Lambdas and tables too', () => {
    const named = (type: string) => Object.values(template.findResources(type))
      .map(resource => (resource.Properties.Tags ?? []).find((tag: any) => tag.Key === 'Name')?.Value);
    expect(named('AWS::Lambda::Function').filter(name => name)).toEqual(
      expect.arrayContaining(['research-administration-res-admin-api-example-lambda'])
    );
    expect(named('AWS::DynamoDB::Table')).toEqual(Array(6).fill('research-administration-res-admin-api-example-dynamodbtbl'));
    expect(named('AWS::Logs::LogGroup')).toEqual(Array(3).fill('research-administration-res-admin-api-example-cwloggroup'));
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      Tags: Match.arrayWith([{ Key: 'Landscape', Value: 'example' }, { Key: 'Service', Value: 'research-administration' }])
    });
  });
});

describe('the API at the page\'s host', () => {
  /** The stack with a stand-in for the Shibboleth construct's distribution: an edge function on the page's behavior */
  const distributionOf = (overrides: Partial<IContext> = {}) => {
    const stack = newStack(overrides);
    const edge = new experimental.EdgeFunction(stack, 'edge', {
      runtime: Runtime.NODEJS_22_X, handler: 'index.handler', code: Code.fromInline('exports.handler = async () => {}')
    });
    const distribution = new Distribution(stack, 'distribution', {
      defaultBehavior: {
        origin: stack.uiOrigin,
        edgeLambdas: [{ functionVersion: edge.currentVersion, eventType: LambdaEdgeEventType.ORIGIN_REQUEST }],
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS
      }
    });
    addApiBehaviors(distribution, stack.apiOrigin);
    const template = Template.fromStack(stack);
    const { DistributionConfig: config } = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties;
    const originOf = (behavior: any) => config.Origins.find((origin: any) => origin.Id === behavior.TargetOriginId);
    return { stack, template, config, originOf };
  };

  it('is one behavior a version, with no sign-in, no cache and no plain HTTP, in front of the API Lambda', () => {
    const { stack, template, config, originOf } = distributionOf();
    expect(config.CacheBehaviors.map((behavior: any) => behavior.PathPattern)).toEqual(['/api/v1/*']);
    const [behavior] = config.CacheBehaviors;
    expect(config.DefaultCacheBehavior.LambdaFunctionAssociations).toHaveLength(1);
    expect(behavior).not.toHaveProperty('LambdaFunctionAssociations');
    expect(behavior).not.toHaveProperty('FunctionAssociations');
    expect(behavior).toMatchObject({
      ViewerProtocolPolicy: 'https-only',
      AllowedMethods: expect.arrayContaining(['GET', 'HEAD', 'POST', 'DELETE']),
      // AWS's managed policies: CachingDisabled, AllViewerExceptHostHeader
      CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
      OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
    });

    const origin = originOf(behavior);
    const urlId = stack.getLogicalId(stack.apiFunctionUrl.node.defaultChild as cdk.CfnElement);
    expect(JSON.stringify(origin.DomainName)).toContain(urlId);
    expect(originOf(config.DefaultCacheBehavior).Id).not.toBe(origin.Id);
    expect(origin.CustomOriginConfig).toMatchObject({ OriginProtocolPolicy: 'https-only', OriginReadTimeout: 60 });
    expect(origin.OriginCustomHeaders).toEqual([
      { HeaderName: 'X-Origin-Verify', HeaderValue: environmentOf(template, 'res-admin-api-example-api').ORIGIN_VERIFY_SECRET }
    ]);
  });

  it('waits as long as each web Lambda may take, but no longer than CloudFront can, and searches end before that', () => {
    const waits = (LAMBDA: IContext['LAMBDA']) => {
      const { template, config, originOf } = distributionOf({ LAMBDA });
      const [ui, api] = [config.DefaultCacheBehavior, config.CacheBehaviors[0]]
        .map(behavior => originOf(behavior).CustomOriginConfig.OriginReadTimeout);
      const limitOf = (kind: string) => environmentOf(template, `res-admin-api-example-${kind}`).SEARCH_TIME_LIMIT_SECONDS;
      return { ui: [ui, limitOf('ui')], api: [api, limitOf('api')] };
    };
    expect(waits({})).toEqual({ ui: [30, '25'], api: [60, '55'] });
    expect(waits({ ui: { timeoutSeconds: 40 }, api: { timeoutSeconds: 300 } })).toEqual({ ui: [40, '35'], api: [60, '55'] });
  });

  it('needs a host name in the context', () => {
    const { ORIGIN } = loadContext('no-such-landscape').context;
    expect(() => newStack({ ORIGIN: { ...ORIGIN!, subdomain: undefined } as IContext['ORIGIN'] })).toThrow(/ORIGIN.subdomain/);
  });
});

describe('a context naming its secrets', () => {
  it('grants a complete ARN as it is, in its own region', () => {
    const arn = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:huron-person-fargate-processor/integration/_config/preview-AbCdEf';
    const { stack, template } = synth({ INTEGRATION_CONFIG: { secret: arn }, SERVICE_SECRET: { secretName: 'lookup/own' } });
    expect(stack.integrationSecret).toEqual({ nameOrArn: arn, region: 'us-east-1', grantArn: arn });
    expect(environmentOf(template, 'res-admin-api-example-api')).toMatchObject({
      INTEGRATION_SECRET_NAME: arn, INTEGRATION_SECRET_REGION: 'us-east-1', SERVICE_SECRET_NAME: 'lookup/own'
    });
  });

  it('keeps a cookie name the context sets', () => {
    const context = loadContext('no-such-landscape').context;
    expect(signInContext({ ...context, SHIBBOLETH: { ...context.SHIBBOLETH, cookieName: 'mine' } }).SHIBBOLETH.cookieName).toBe('mine');
  });
});
