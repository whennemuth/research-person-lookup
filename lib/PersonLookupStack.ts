import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import { IContext } from '../context/IContext';

export type PersonLookupStackProps = cdk.StackProps & { context: IContext };

/**
 * One landscape's stack. Empty until the CDK phase adds the tables, the UI Lambda behind CloudFront and the
 * Shibboleth construct, the API Lambda with its own Function URL, the refresh Lambda and its schedule, the secret
 * and the tags. Until then the app runs only on the local server (scripts/LocalLaunch.ts).
 */
export class PersonLookupStack extends cdk.Stack {
  readonly context: IContext;

  constructor(scope: Construct, id: string, props: PersonLookupStackProps) {
    super(scope, id, props);
    this.context = props.context;
  }
}
