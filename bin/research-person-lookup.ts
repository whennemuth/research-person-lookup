#!/usr/bin/env node
/**
 * The CDK app: one stack per landscape, from that landscape's context file (adapted from pi-status's bin/pi-status.ts).
 *
 *   npx cdk synth -c landscape=staging      reads context/staging.context.json (else context/context.json)
 *
 * With neither file, the placeholder context/example.context.json is used so synth still works (with a warning); its
 * placeholder account matches no credentials, so a deploy of it is refused.
 */
import * as cdk from 'aws-cdk-lib/core';
import { loadContext } from '../context/loadContext';
import { PersonLookupStack } from '../lib/PersonLookupStack';
import { stackName } from '../lib/StackName';

const app = new cdk.App();
const landscape: string | undefined = app.node.tryGetContext('landscape') ?? process.env.LANDSCAPE;
const { context, file, example } = loadContext(landscape);
if (example) {
  console.warn(`No context file for ${landscape ? `the ${landscape} landscape` : 'a landscape'}: synthesizing from ${file}, ` +
    'which holds placeholder values only and must not be deployed.');
}

const { ACCOUNT, REGION, TAGS } = context;
const stack = new PersonLookupStack(app, stackName(context), {
  context,
  env: { account: ACCOUNT, region: REGION },
  description: `Research person lookup (${TAGS.Landscape})`
});
if (example) {
  // A warning, since an error would fail synth too. A deploy is refused anyway: the example names the placeholder
  // account 123456789012, which no credentials match
  cdk.Annotations.of(stack).addWarningV2('person-lookup:example-context',
    'Synthesized from context/example.context.json (placeholder values): create a context file for this landscape before deploying.');
}
