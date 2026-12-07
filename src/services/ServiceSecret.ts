/**
 * The service's own secret: what the Lambdas need that no one else should see. One JSON object:
 *
 *   apiJwtPrivateKey    the API's JWT signing key (PEM, an ES256 P-256 private key)
 *   apiJwtKid           its key id, named in each JWT's header
 *   auditHmacKey        the key the audit masks identifying search values with
 *   huronPersonConfig   optional: a Partial<Config> laid over the landscape's integration config secret, for the
 *                       service's own credentials (a read-only Huron user's external token, its own CDM API key).
 *                       Until it has them, it uses the integration's.
 *
 * The stack names the secret (SERVICE_SECRET_NAME) and grants the Lambdas read access; it never reads or writes the
 * values, so they stay out of templates. Each Lambda reads it once per instance, on its first request. The secret is
 * made before the first deploy and outlives the stack, so the audit's masks stay comparable across a redeploy.
 *
 * A harness (LOOKUP_SERVICE_SECRET) makes and keeps it, for the landscape whose context file it is given:
 *
 *   npx tsx src/services/ServiceSecret.ts
 *
 * with, in .env (see example-env.md):
 *   LOOKUP_SERVICE_SECRET_TASK        read (which fields are set, no values), create (refuses if the secret exists), or
 *                                     set-config (replaces huronPersonConfig, keeping the keys)
 *   LOOKUP_SERVICE_SECRET_LANDSCAPE   the landscape: its context file names the secret, region and tags
 *   LOOKUP_SERVICE_SECRET_CONFIG      set-config: the Partial<Config> as JSON, or a path to a JSON file; {} removes it
 */
import { CreateSecretCommand, GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { generateKeyPairSync, randomBytes } from 'crypto';
import type { Config } from 'integration-huron-person';

/** The Lambdas' environment variables naming the secret (set by the stack) */
export const SERVICE_SECRET_NAME = 'SERVICE_SECRET_NAME';
export const SERVICE_SECRET_REGION = 'SERVICE_SECRET_REGION';

export type ServiceSecretValues = {
  apiJwtPrivateKey?: string;
  apiJwtKid?: string;
  auditHmacKey?: string;
  huronPersonConfig?: Partial<Config>;
};

/** The shortest audit key accepted, as the audit's own check */
const MIN_AUDIT_KEY_LENGTH = 16;

/** The secret's values, checked: a field of the wrong type is an error that names the field, never its value */
export const parseServiceSecret = (text: string | undefined): ServiceSecretValues => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text ?? '');
  } catch {
    throw new Error('The service secret is not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The service secret is not a JSON object');
  }
  const values = parsed as Record<string, unknown>;
  for (const field of ['apiJwtPrivateKey', 'apiJwtKid', 'auditHmacKey'] as const) {
    if (values[field] !== undefined && typeof values[field] !== 'string') {
      throw new Error(`The service secret's ${field} is not a string`);
    }
  }
  const config = values.huronPersonConfig;
  if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
    throw new Error("The service secret's huronPersonConfig is not an object");
  }
  if (typeof values.apiJwtPrivateKey === 'string' && !/^-----BEGIN (EC )?PRIVATE KEY-----/.test(values.apiJwtPrivateKey.trim())) {
    throw new Error("The service secret's apiJwtPrivateKey is not a PEM private key");
  }
  if (typeof values.auditHmacKey === 'string' && values.auditHmacKey.length < MIN_AUDIT_KEY_LENGTH) {
    throw new Error(`The service secret's auditHmacKey is shorter than ${MIN_AUDIT_KEY_LENGTH} characters`);
  }
  return {
    ...(values.apiJwtPrivateKey !== undefined && { apiJwtPrivateKey: values.apiJwtPrivateKey as string }),
    ...(values.apiJwtKid !== undefined && { apiJwtKid: values.apiJwtKid as string }),
    ...(values.auditHmacKey !== undefined && { auditHmacKey: values.auditHmacKey as string }),
    ...(config !== undefined && { huronPersonConfig: config as Partial<Config> })
  };
};

/** What reads the secret (tests stand in for the client) */
export type SecretReader = Pick<SecretsManagerClient, 'send'>;

/** The secret's values, or undefined when it doesn't exist */
export const readServiceSecret = async (secretId: string, client: SecretReader): Promise<ServiceSecretValues | undefined> => {
  try {
    const result = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    return parseServiceSecret(result.SecretString);
  } catch (error) {
    if ((error as { name?: string })?.name === 'ResourceNotFoundException') {
      return undefined;
    }
    throw error;
  }
};

/**
 * The secret's values in the Lambda's environment: read from SERVICE_SECRET_NAME when set (deployed), else none, so a
 * local run takes its keys from its own environment (API_JWT_PRIVATE_KEY, AUDIT_HMAC_KEY) or makes them at start-up.
 */
export const serviceSecretFromEnvironment = async (env: NodeJS.ProcessEnv = process.env, client?: SecretReader): Promise<ServiceSecretValues> => {
  const name = env[SERVICE_SECRET_NAME];
  if (!name) {
    return {};
  }
  const region = env[SERVICE_SECRET_REGION] || undefined;
  const values = await readServiceSecret(name, client ?? new SecretsManagerClient(region ? { region } : {}));
  if (!values) {
    throw new Error(`The service secret ${name} does not exist: make it with the LOOKUP_SERVICE_SECRET harness`);
  }
  return values;
};

/** New keys for a new secret: a signing key pair (its id dated, so a later key can be told apart) and an audit key */
export const newServiceSecretValues = (now: Date = new Date()): Required<Omit<ServiceSecretValues, 'huronPersonConfig'>> => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    apiJwtPrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    apiJwtKid: `api-${now.toISOString().slice(0, 10).replace(/-/g, '')}`,
    auditHmacKey: randomBytes(32).toString('base64url')
  };
};

/** Paths of every leaf an object sets (`dataTarget.endpointConfig.externalToken`), to describe a config without values */
const leafPaths = (value: unknown, prefix = ''): string[] =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix ? `${prefix}.${key}` : key))
    : [prefix];

/** Which fields the secret sets, with no value but the key id: what the harness's read prints */
export const describeServiceSecret = (values: ServiceSecretValues): object => ({
  apiJwtPrivateKey: values.apiJwtPrivateKey ? 'set' : 'missing',
  apiJwtKid: values.apiJwtKid ?? 'missing',
  auditHmacKey: values.auditHmacKey ? 'set' : 'missing',
  huronPersonConfig: values.huronPersonConfig ? leafPaths(values.huronPersonConfig) : 'none (the integration\'s credentials)'
});

/** A Partial<Config> from JSON text or a JSON file's path */
const configFrom = (text: string): Partial<Config> => {
  const trimmed = text.trim();
  const json = trimmed.startsWith('{') ? trimmed : require('fs').readFileSync(trimmed, 'utf-8');
  const config = parseServiceSecret(JSON.stringify({ huronPersonConfig: JSON.parse(json) })).huronPersonConfig!;
  return config;
};

if (require.main === module) {
  (async () => {
    require('dotenv').config({ quiet: true });
    const { TestEnvironment } = require('integration-core') as typeof import('integration-core');
    const testEnvironment = TestEnvironment('LOOKUP_SERVICE_SECRET');
    ['TASK', 'LANDSCAPE', 'CONFIG'].forEach(testEnvironment.getVarOrEmptyString);
    const { TASK = 'read', LANDSCAPE = '', CONFIG = '' } = process.env;

    const { loadContext } = require('../../context/loadContext') as typeof import('../../context/loadContext');
    const { defaultServiceSecretName } = require('../../context/IContext') as typeof import('../../context/IContext');
    if (!LANDSCAPE) {
      throw new Error('Set LOOKUP_SERVICE_SECRET_LANDSCAPE: its context file names the secret');
    }
    const { context, file, example } = loadContext(LANDSCAPE);
    if (example) {
      throw new Error(`No context file for the ${LANDSCAPE} landscape (context/${LANDSCAPE}.context.json)`);
    }
    const name = context.SERVICE_SECRET?.secretName || defaultServiceSecretName(context);
    const client = new SecretsManagerClient({ region: context.REGION });
    const current = await readServiceSecret(name, client);
    console.log(`The service secret ${name} (${context.REGION}), from ${file}`);

    switch (TASK) {
      case 'read':
        console.log(current ? JSON.stringify(describeServiceSecret(current), null, 2) : 'It does not exist: run with TASK=create');
        return;
      case 'create': {
        if (current) {
          throw new Error('It exists already, and create never replaces it: its audit key keeps the masks comparable');
        }
        const values: ServiceSecretValues = { ...newServiceSecretValues(), ...(CONFIG && { huronPersonConfig: configFrom(CONFIG) }) };
        const { TAGS } = context;
        const result = await client.send(new CreateSecretCommand({
          Name: name,
          Description: `The research person lookup's own keys and credentials (${TAGS.Landscape})`,
          SecretString: JSON.stringify(values),
          Tags: Object.entries(TAGS).filter(([, value]) => value).map(([Key, Value]) => ({ Key, Value: `${Value}` }))
        }));
        console.log(`Created ${result.ARN}:`, JSON.stringify(describeServiceSecret(values), null, 2));
        return;
      }
      case 'set-config': {
        if (!current) {
          throw new Error('It does not exist: run with TASK=create');
        }
        if (!CONFIG) {
          throw new Error('Set LOOKUP_SERVICE_SECRET_CONFIG to the Partial<Config> (JSON, or a JSON file\'s path), or {} to remove it');
        }
        const config = configFrom(CONFIG);
        const { huronPersonConfig, ...keys } = current;
        const values: ServiceSecretValues = { ...keys, ...(Object.keys(config).length && { huronPersonConfig: config }) };
        await client.send(new PutSecretValueCommand({ SecretId: name, SecretString: JSON.stringify(values) }));
        console.log('Updated:', JSON.stringify(describeServiceSecret(values), null, 2));
        console.log('Running Lambdas keep what they read until their next cold start.');
        return;
      }
      default:
        throw new Error(`Unknown LOOKUP_SERVICE_SECRET_TASK ${TASK}: read, create or set-config`);
    }
  })().catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
    process.exit(1);
  });
}
