import * as cdk from 'aws-cdk-lib/core';
import { Template } from 'aws-cdk-lib/assertions';
import { experimental } from 'aws-cdk-lib/aws-cloudfront';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';
import { loadContext } from '../context/loadContext';
import { ConsoleTreeAspect, SIGN_IN_ID } from '../lib/ConsoleTree';
import { ResearchAdminApiStack } from '../lib/ResearchAdminApiStack';

type Resources = Record<string, any>;

/**
 * The stack with path metadata, as the CDK CLI synthesizes it, and a stand-in for the Shibboleth construct (which needs
 * AWS at synth) that uses the CDK features whose helpers it brings.
 */
const synth = (placed: boolean): Resources => {
  const { context } = loadContext('no-such-landscape');
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [], 'aws:cdk:enable-path-metadata': true } });
  const stack = new ResearchAdminApiStack(app, 'lookup', { context, env: { account: '123456789012', region: 'us-east-2' } });
  const signIn = new Construct(stack, SIGN_IN_ID);
  const bucket = new Bucket(signIn, 'bucket', { autoDeleteObjects: true, removalPolicy: cdk.RemovalPolicy.DESTROY });
  new BucketDeployment(signIn, 'deployment', { destinationBucket: bucket, sources: [Source.data('a.txt', 'a')] });
  const edge = new experimental.EdgeFunction(signIn, 'edge', {
    runtime: Runtime.NODEJS_22_X, handler: 'index.handler', code: Code.fromInline('exports.handler = async () => {}')
  });
  new cdk.CfnOutput(signIn, 'edge-arn', { value: edge.currentVersion.functionArn });
  if (placed) {
    ConsoleTreeAspect.applyTo(stack);
  }
  return Template.fromStack(stack).toJSON().Resources;
};

const pathsOf = (resources: Resources): string[] =>
  Object.values(resources).map(resource => resource.Metadata['aws:cdk:path'].replace(/^lookup\//, ''));

describe('the CloudFormation console\'s tree', () => {
  const resources = synth(true);
  const paths = pathsOf(resources);
  const under = (group: string) => paths.filter(path => path.startsWith(`${group}/`)).map(path => path.slice(group.length + 1)).sort();

  it('has only the groups it means to at the top', () => {
    expect([...new Set(paths.map(path => path.split('/')[0]))].sort()).toEqual(['lambdas', SIGN_IN_ID, 'tables']);
  });

  it('groups the tables, and each Lambda with what belongs to it', () => {
    expect(under('tables')).toEqual(['access', 'audit', 'orgs', 'rate', 'roles', 'tokens']);
    const web = ['function', 'invoke-function', 'invoke-function-url', 'logs', 'role', 'role-policy', 'url'];
    expect(under('lambdas/ui')).toEqual(web);
    expect(under('lambdas/api')).toEqual([...web, 'url-parameter']);
    expect(under('lambdas/refresh')).toEqual([
      'TriggerProvider/Function', 'TriggerProvider/Role', 'first-refresh', 'function', 'logs', 'role', 'role-policy',
      'schedule', 'schedule-permission', 'version'
    ]);
  });

  it('puts the helpers CDK makes for the sign-in under it', () => {
    expect(under(SIGN_IN_ID)).toEqual(expect.arrayContaining([
      'AutoDeleteProvider/Function', 'AutoDeleteProvider/Role',
      'distribution/ArnReaderProvider/Function', 'distribution/ArnReaderProvider/Role',
      'context/config-deployment/CustomResource/DeploymentProvider/Function',
      'context/config-deployment/CustomResource/DeploymentProvider/Role',
      'context/config-deployment/CustomResource/DeploymentProvider/RolePolicy'
    ]));
  });

  it('gives no two resources the same place, nor a resource the name of a group', () => {
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter(path => paths.some(other => other.startsWith(`${path}/`)))).toEqual([]);
  });

  it('changes nothing but the paths, so that a deploy replaces nothing', () => {
    // The origin verification value is made at each synth
    const bare = (from: Resources) => JSON.parse(JSON.stringify(from, (key, value) => key === 'aws:cdk:path' ? undefined : value)
      .replace(/cf-origin-verify-[\w-]+/g, 'made-at-synth'));
    const unplaced = synth(false);
    expect(bare(resources)).toEqual(bare(unplaced));
    expect(pathsOf(unplaced)).not.toEqual(paths);
  });
});
