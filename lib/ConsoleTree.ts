/**
 * Where the stack's resources appear in the CloudFormation console's tree view. The console builds that tree from each
 * resource's `aws:cdk:path` metadata: every segment but the last is a group, and the last labels the resource (a last
 * segment of `Resource` shows as its logical id). Left alone, every construct of the stack is a group at the top, and
 * the helpers CDK makes for custom resources are too, under names such as
 * `Custom::CDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C`. With this the top level holds only:
 *
 *   tables                  the six tables
 *   lambdas                 ui, api and refresh, each with its role, log group, URL or schedule
 *   shibboleth-sp-at-edge   the sign-in (lib/SignIn.ts), and the CDK helpers that serve it
 *   CDKMetadata
 *
 * Only the metadata changes. The constructs stay where they are, as a resource's logical id comes from its place in the
 * construct tree: moving one would replace it, and the tables, Lambdas and log groups have fixed names, so that deploy
 * would fail. The helpers' names are those the fargate dashboard shows (from fargate's lib/SingletonPlacement.ts).
 */
import { AspectPriority, Aspects, CfnResource, IAspect, Stack } from 'aws-cdk-lib';
import { PATH_METADATA_KEY } from 'aws-cdk-lib/cx-api';
import { IConstruct } from 'constructs';

/**
 * The Shibboleth construct's id in the stack. Its resources' logical ids come from it, so changing it would replace
 * them. Kept out of ResourceNames.ts, which the Lambdas bundle.
 */
export const SIGN_IN_ID = 'shibboleth-sp-at-edge';

const BUCKET_DEPLOYMENT = '^Custom::CDKBucketDeployment\\w+';
const DEPLOYMENT_PROVIDER = `${SIGN_IN_ID}/context/config-deployment/CustomResource/DeploymentProvider`;

/** A resource's path below the stack, and where the console shows it. The first match counts; no match stays put */
const PLACES: [RegExp, string][] = [
  [/^(\w+)-table\/Resource$/, 'tables/$1'],

  [/^(\w+)-function\/Resource$/, 'lambdas/$1/function'],
  [/^(\w+)-function\/ServiceRole\/Resource$/, 'lambdas/$1/role'],
  [/^(\w+)-function\/ServiceRole\/DefaultPolicy\/Resource$/, 'lambdas/$1/role-policy'],
  [/^(\w+)-function\/FunctionUrl\/Resource$/, 'lambdas/$1/url'],
  [/^(\w+)-function\/(invoke-function(?:-url)?)$/, 'lambdas/$1/$2'],
  [/^(\w+)-function\/CurrentVersion\/Resource$/, 'lambdas/$1/version'],
  [/^(\w+)-logs\/Resource$/, 'lambdas/$1/logs'],
  [/^api-url\/Resource$/, 'lambdas/api/url-parameter'],
  [/^refresh-schedule\/Resource$/, 'lambdas/refresh/schedule'],
  [/^refresh-schedule\/AllowEventRule\w+$/, 'lambdas/refresh/schedule-permission'],
  [/^first-refresh\/Default\/Default$/, 'lambdas/refresh/first-refresh'],
  [/^AWSCDK\.TriggerCustomResourceProviderCustomResourceProvider\/Handler$/, 'lambdas/refresh/TriggerProvider/Function'],
  [/^AWSCDK\.TriggerCustomResourceProviderCustomResourceProvider\/Role$/, 'lambdas/refresh/TriggerProvider/Role'],

  [/^Custom::S3AutoDeleteObjectsCustomResourceProvider\/Handler$/, `${SIGN_IN_ID}/AutoDeleteProvider/Function`],
  [/^Custom::S3AutoDeleteObjectsCustomResourceProvider\/Role$/, `${SIGN_IN_ID}/AutoDeleteProvider/Role`],
  [/^Custom::CrossRegionStringParameterReaderCustomResourceProvider\/Handler$/, `${SIGN_IN_ID}/distribution/ArnReaderProvider/Function`],
  [/^Custom::CrossRegionStringParameterReaderCustomResourceProvider\/Role$/, `${SIGN_IN_ID}/distribution/ArnReaderProvider/Role`],
  [new RegExp(`${BUCKET_DEPLOYMENT}/Resource$`), `${DEPLOYMENT_PROVIDER}/Function`],
  [new RegExp(`${BUCKET_DEPLOYMENT}/Resource/logGroup/Resource$`), `${DEPLOYMENT_PROVIDER}/LogGroup`],
  [new RegExp(`${BUCKET_DEPLOYMENT}/LogGroup/Resource$`), `${DEPLOYMENT_PROVIDER}/DefaultLogGroup`],
  [new RegExp(`${BUCKET_DEPLOYMENT}/ServiceRole/Resource$`), `${DEPLOYMENT_PROVIDER}/Role`],
  [new RegExp(`${BUCKET_DEPLOYMENT}/ServiceRole/DefaultPolicy/Resource$`), `${DEPLOYMENT_PROVIDER}/RolePolicy`]
];

/** The path the console shows for a path below the stack */
const consolePath = (path: string): string => {
  const place = PLACES.find(([from]) => from.test(path));
  return place ? path.replace(place[0], place[1]) : path;
};

/** Gives each resource its place. Without path metadata (`--no-path-metadata`) there is nothing to change. */
export class ConsoleTreeAspect implements IAspect {
  /** Runs after the other aspects on each construct, some of which add resources (the helpers' log groups) */
  static applyTo(stack: Stack): void {
    Aspects.of(stack).add(new ConsoleTreeAspect(), { priority: AspectPriority.READONLY });
  }

  visit(node: IConstruct): void {
    if (!CfnResource.isCfnResource(node)) {
      return;
    }
    const prefix = `${Stack.of(node).node.path}/`;
    const path = node.getMetadata(PATH_METADATA_KEY);
    if (typeof path === 'string' && path.startsWith(prefix)) {
      node.addMetadata(PATH_METADATA_KEY, prefix + consolePath(path.slice(prefix.length)));
    }
  }
}
