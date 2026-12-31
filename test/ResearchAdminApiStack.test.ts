import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { IContext } from '../context/IContext';
import { loadContext } from '../context/loadContext';
import { ResearchAdminApiStack } from '../lib/ResearchAdminApiStack';
import { MAX_STACK_NAME_LENGTH, stackName } from '../lib/StackName';
import { AUTH_COOKIE_NAME, signInContext } from '../lib/SignIn';
import { BU_NameTagAspect, TaggingAspect } from '../lib/Tagging';

/**
 * The stack without its sign-in (lib/SignIn.ts needs AWS at synth), from the example context, with bundling skipped so
 * each synth takes a moment rather than esbuild's seconds.
 */
const synth = (overrides: Partial<IContext> = {}, props: { jwtPublicKey?: string } = {}): { stack: ResearchAdminApiStack; template: Template } => {
  const context = signInContext({ ...loadContext('no-such-landscape').context, ...overrides });
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new ResearchAdminApiStack(app, stackName(context), {
    context, env: { account: context.ACCOUNT, region: context.REGION }, authCookieName: context.SHIBBOLETH.cookieName, ...props
  });
  const tags = Object.fromEntries(Object.entries(context.TAGS).filter(([, value]) => value)) as { [key: string]: string };
  new TaggingAspect(stack, tags).applyTags({ aspect: new BU_NameTagAspect(tags) });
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
    template.hasResourceProperties('AWS::SSM::Parameter', { Name: '/res-admin-api/example/api-url' });
    template.hasOutput('ApiUrl', {});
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

  it('gives the UI what the sign-in needs, and the API URL', () => {
    const environment = environmentOf(template, 'res-admin-api-example-ui');
    expect(environment).toMatchObject({
      AUTH_COOKIE_NAME: AUTH_COOKIE_NAME, APP_LOGIN_HEADER: 'SHIB-HANDLER', APP_LOGOUT_HEADER: 'SHIB-IDP-LOGOUT', APP_AUTHORIZATION: 'true',
      JWT_PUBLIC_KEY: expect.stringContaining('PUBLIC KEY'), ORIGIN_VERIFY_SECRET: expect.stringMatching(/^cf-origin-verify-/)
    });
    expect(JSON.stringify(environment.API_URL)).toContain('FunctionUrl');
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
