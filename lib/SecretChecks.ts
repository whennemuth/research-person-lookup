/**
 * Synth-time checks of the secrets the stack names, so a deploy fails before CloudFormation starts rather than at the
 * Lambdas' first request. Values are read only to be checked: nothing read reaches the template, and errors name a
 * secret or a field, never a value.
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { readServiceSecret } from '../src/services/ServiceSecret';
import { SecretReference } from './ResearchAdminApiStack';

const clientFor = (secret: SecretReference) => new SecretsManagerClient({ region: secret.region });

/** The service's secret exists, parses, and holds both keys (src/services/ServiceSecret.ts) */
export const checkServiceSecret = async (secret: SecretReference): Promise<string[]> => {
  const values = await readServiceSecret(secret.nameOrArn, clientFor(secret));
  if (!values) {
    return [`The service secret ${secret.nameOrArn} does not exist: make it with the LOOKUP_SERVICE_SECRET harness (TASK=create)`];
  }
  return [
    !values.apiJwtPrivateKey && `The service secret ${secret.nameOrArn} has no apiJwtPrivateKey`,
    !values.auditHmacKey && `The service secret ${secret.nameOrArn} has no auditHmacKey`
  ].filter((problem): problem is string => !!problem);
};

/** The integration config secret exists and holds a config with a data source and target (a Partial<Config>) */
export const checkIntegrationSecret = async (secret: SecretReference): Promise<string[]> => {
  let text: string | undefined;
  try {
    text = (await clientFor(secret).send(new GetSecretValueCommand({ SecretId: secret.nameOrArn }))).SecretString;
  } catch (error) {
    if ((error as { name?: string })?.name === 'ResourceNotFoundException') {
      return [`The integration config secret ${secret.nameOrArn} does not exist: set INTEGRATION_CONFIG.secret in the context`];
    }
    throw error;
  }
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(text ?? '');
  } catch {
    return [`The integration config secret ${secret.nameOrArn} is not JSON`];
  }
  return ['dataSource', 'dataTarget']
    .filter(field => !config || typeof config[field] !== 'object')
    .map(field => `The integration config secret ${secret.nameOrArn} has no ${field}`);
};
