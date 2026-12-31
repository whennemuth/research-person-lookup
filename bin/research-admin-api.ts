#!/usr/bin/env node
/**
 * The CDK app: one stack per landscape, from that landscape's context file (adapted from pi-status's bin/pi-status.ts).
 *
 *   npx cdk synth -c landscape=staging      reads context/staging.context.json (else context/context.json)
 *
 * A landscape's synth needs AWS credentials: it checks the two secrets the stack names (lib/SecretChecks.ts), reads the
 * sign-in's JWT public key, and the Shibboleth construct checks the hosted zone and certificate (lib/SignIn.ts).
 *
 * With neither context file, the placeholder context/example.context.json is used so synth still works without AWS
 * (with a warning, and without the sign-in or the checks); its placeholder account matches no credentials, so a deploy
 * of it is refused.
 */
import * as cdk from 'aws-cdk-lib/core';
import { loadContext } from '../context/loadContext';
import { ConsoleTreeAspect } from '../lib/ConsoleTree';
import { ResearchAdminApiStack } from '../lib/ResearchAdminApiStack';
import { checkIntegrationSecret, checkServiceSecret } from '../lib/SecretChecks';
import { addSignIn, readJwtPublicKey, signInContext } from '../lib/SignIn';
import { stackName } from '../lib/StackName';
import { BU_NameTagAspect, TaggingAspect } from '../lib/Tagging';

const main = async (): Promise<void> => {
  const app = new cdk.App();
  const landscape: string | undefined = app.node.tryGetContext('landscape') ?? process.env.LANDSCAPE;
  const loaded = loadContext(landscape);
  const { file, example } = loaded;
  const context = signInContext(loaded.context);
  const { ACCOUNT, REGION, TAGS } = context;
  const tags = Object.fromEntries(Object.entries(TAGS).filter(([, value]) => value)) as { [key: string]: string };

  if (example) {
    console.warn(`No context file for ${landscape ? `the ${landscape} landscape` : 'a landscape'}: synthesizing from ${file}, ` +
      'which holds placeholder values only and must not be deployed. The sign-in and the secret checks are left out.');
  }

  const stack = new ResearchAdminApiStack(app, stackName(context), {
    context,
    env: { account: ACCOUNT, region: REGION },
    description: `Research admin API (${TAGS.Landscape})`,
    authCookieName: context.SHIBBOLETH.cookieName,
    jwtPublicKey: example ? undefined : await readJwtPublicKey(context)
  });

  if (example) {
    // A warning, since an error would fail synth too. A deploy is refused anyway: the example names the placeholder
    // account 123456789012, which no credentials match
    cdk.Annotations.of(stack).addWarningV2('research-admin-api:example-context',
      'Synthesized from context/example.context.json (placeholder values): create a context file for this landscape before deploying.');
  } else {
    const problems = [...await checkServiceSecret(stack.serviceSecret), ...await checkIntegrationSecret(stack.integrationSecret)];
    if (problems.length) {
      throw new Error(`The stack's secrets aren't ready:\n- ${problems.join('\n- ')}`);
    }
    await addSignIn(stack, context);
  }

  // How the CloudFormation console shows the stack
  ConsoleTreeAspect.applyTo(stack);

  // Every stack the app makes is tagged: this one, and the Shibboleth construct's us-east-1 edge-lambda stack
  for (const child of app.node.children) {
    if (child instanceof cdk.Stack) {
      new TaggingAspect(child, tags).applyTags({ aspect: new BU_NameTagAspect(tags) });
    }
  }
};

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
