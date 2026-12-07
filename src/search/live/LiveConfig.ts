/**
 * A landscape's integration config (endpoints and credentials), as integration-huron-person's ConfigManager reads it.
 * The first value found wins, in this order:
 * 1. Environment variables (ConfigFromEnvironment), such as DATATARGET_ENDPOINTCONFIG_EXTERNAL_TOKEN,
 *    DATATARGET_ENDPOINTCONFIG_LOGIN_USERID and DATASOURCE_ENDPOINTCONFIG_PERSON_API_KEY: a local run's own
 *    credentials. A deployed Lambda sets none.
 * 2. The service's own credentials (`credentials`): deployed, the service secret's huronPersonConfig
 *    (src/services/ServiceSecret.ts), when it has them.
 * 3. INTEGRATION_CONFIG_PATH, a config.json file, when set (a local run without AWS access, e.g. integration-huron-
 *    person's config/config.json); otherwise the landscape's integration config secret in Secrets Manager:
 *    INTEGRATION_SECRET_NAME (a name or ARN; the stack sets it from the context's INTEGRATION_CONFIG), else
 *    `huron-person-fargate-processor/integration/_config/<landscape>` (the name the fargate stack gives it), in
 *    INTEGRATION_SECRET_REGION (default us-east-2).
 */
import { Config, ConfigManager } from 'integration-huron-person';

export const INTEGRATION_CONFIG_PATH = 'INTEGRATION_CONFIG_PATH';
export const INTEGRATION_SECRET_NAME = 'INTEGRATION_SECRET_NAME';
export const INTEGRATION_SECRET_REGION = 'INTEGRATION_SECRET_REGION';

export const integrationSecretName = (landscape: string): string =>
  process.env[INTEGRATION_SECRET_NAME] || `huron-person-fargate-processor/integration/_config/${landscape}`;

export const loadLiveConfig = async (landscape: string, credentials?: Partial<Config>): Promise<Config> => {
  const manager = ConfigManager.getInstance().reset().fromEnvironment();
  if (credentials) {
    manager.fromPartial(credentials);
  }
  const configPath = process.env[INTEGRATION_CONFIG_PATH];
  if (configPath) {
    manager.fromFileSystem(configPath);
  } else {
    manager.fromSecretManager(integrationSecretName(landscape), process.env[INTEGRATION_SECRET_REGION] || 'us-east-2');
  }
  return manager.getConfigAsync('none');
};
