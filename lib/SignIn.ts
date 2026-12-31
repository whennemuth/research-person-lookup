/**
 * The sign-in: shibboleth-sp-at-edge's construct puts CloudFront, its Lambda@Edge functions (in a us-east-1 stack of
 * their own) and the host name's A record in front of the UI Lambda's Function URL. Adapted from the fargate
 * dashboard's lib/DashboardStacks.ts, lib/Stack.ts and lib/JwtPublicKey.ts (integration-huron-person-fargate/
 * dashboard/), for an always-authenticated app with a sign-in of its own.
 *
 * Every step here needs AWS at synth: the construct checks the hosted zone, the certificate and the Shibboleth
 * secret, and the JWT public key is read from that secret. So the CDK tests build ResearchAdminApiStack without it.
 */
import { OriginFunctionUrl, OriginType, SecretsManagerSecret, ShibbolethAtEdgeConstruct } from 'shibboleth-sp-at-edge';
import { IContext } from '../context/IContext';
import { addApiBehaviors } from './ApiBehaviors';
import { SIGN_IN_ID } from './ConsoleTree';
import { ResearchAdminApiStack } from './ResearchAdminApiStack';

/**
 * The JWT cookie this app's edge functions set and its UI Lambda reads, when the context names none. It is this
 * app's own, so its sign-in never mixes with another app's under research-test.bu.edu, even one that shares the
 * Shibboleth secret and its JWT keys.
 */
export const AUTH_COOKIE_NAME = 'research-admin-api-auth';

/** The context with the cookie name set */
export const signInContext = (context: IContext): IContext => ({
  ...context,
  SHIBBOLETH: { ...context.SHIBBOLETH, cookieName: context.SHIBBOLETH.cookieName || AUTH_COOKIE_NAME }
});

/**
 * The sign-in's JWT public key, for the UI Lambda to verify sign-in tokens with: read from the Shibboleth secret, whose
 * key pair the edge functions sign tokens with. A public key is no secret; the private key stays out of the Lambda,
 * which gets no access to the Shibboleth secret.
 */
export const readJwtPublicKey = async (context: IContext): Promise<string> => {
  const { secret } = context.SHIBBOLETH;
  const { secretArn, samlPrivateKeySecretFld, samlCertSecretFld, jwtPrivateKeySecretFld, jwtPublicKeySecretFld } = secret;
  const fields = await new SecretsManagerSecret({
    secretName: secretArn,
    fldNames: { samlPrivateKeySecretFld, samlCertSecretFld, jwtPrivateKeySecretFld, jwtPublicKeySecretFld },
    region: secretArn.split(':')[3] || context.REGION
  }).read();
  const publicKey = fields?.[jwtPublicKeySecretFld]?.trim();
  if (!fields) {
    throw new Error(`The Shibboleth secret ${secretArn} can't be found: the UI Lambda verifies sign-in tokens with its JWT public key`);
  }
  if (!publicKey || !/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(publicKey)) {
    throw new Error(`The Shibboleth secret ${secretArn} has no PEM JWT public key in its "${jwtPublicKeySecretFld}" field`);
  }
  return publicKey;
};

/**
 * Put CloudFront in front of the stack's two web Lambdas, at one host: the UI behind the sign-in, and the API's paths
 * without it.
 */
export const addSignIn = async (stack: ResearchAdminApiStack, context: IContext): Promise<void> => {
  // The construct fronts the UI's Function URL, so it needs the URL in its context
  const origin: OriginFunctionUrl = {
    ...(context.ORIGIN ?? { httpsPort: 443, appAuthorization: true }),
    originType: OriginType.FUNCTION_URL,
    url: stack.uiFunctionUrl.url
  };
  const signIn = await ShibbolethAtEdgeConstruct.getInstance({
    scope: stack,
    id: SIGN_IN_ID,
    context: { ...context, ORIGIN: origin },
    httpOriginBase: { originType: OriginType.FUNCTION_URL, httpOrigin: stack.uiOrigin }
  });
  addApiBehaviors(signIn.cloudfrontDistribution.distribution, stack.apiOrigin);
};
