import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { signApiJwt, signingKeyFromPem, verifyApiJwt } from '../../src/api/ApiJwt';
import { handler as apiHandler } from '../../src/handlers/ApiHandler';
import { LambdaFunctionUrlEvent } from '../../src/platform/handlers/LambdaTypes';
import { ServiceProvider } from '../../src/services/ServiceProvider';
import {
  SERVICE_SECRET_NAME, SecretReader, describeServiceSecret, newServiceSecretValues, parseServiceSecret, serviceSecretFromEnvironment
} from '../../src/services/ServiceSecret';

/** A Secrets Manager client answering one secret by name, or ResourceNotFoundException */
const reader = (secrets: Record<string, string>): SecretReader & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    send: (async (command: GetSecretValueCommand) => {
      const id = command.input.SecretId!;
      asked.push(id);
      if (!(id in secrets)) {
        throw Object.assign(new Error('not found'), { name: 'ResourceNotFoundException' });
      }
      return { SecretString: secrets[id] };
    }) as any
  };
};

describe('the service secret', () => {
  it('makes keys the API can sign and check JWTs with, and an audit key', () => {
    const values = newServiceSecretValues(new Date('2026-12-07T12:00:00Z'));
    expect(values.apiJwtKid).toBe('api-20261207');
    expect(values.auditHmacKey.length).toBeGreaterThanOrEqual(32);
    const key = signingKeyFromPem(values.apiJwtKid, values.apiJwtPrivateKey);
    const now = Math.floor(Date.now() / 1000);
    const jwt = signApiJwt({ iss: 'u', aud: 'u', sub: 'bugs', tid: 't', roles: ['ApiUser'], iat: now, exp: now + 60 } as any, key);
    expect(verifyApiJwt(jwt, key, { iss: 'u', aud: 'u' }).sub).toBe('bugs');
  });

  it('parses its fields, and names a bad field without its value', () => {
    const values = newServiceSecretValues();
    const config = { dataTarget: { endpointConfig: { externalToken: 'very-secret-token' } } };
    expect(parseServiceSecret(JSON.stringify({ ...values, huronPersonConfig: config }))).toEqual({ ...values, huronPersonConfig: config });
    expect(() => parseServiceSecret('not json')).toThrow('not JSON');
    expect(() => parseServiceSecret('[]')).toThrow('not a JSON object');
    expect(() => parseServiceSecret(JSON.stringify({ auditHmacKey: 'short-secret' }))).toThrow(/auditHmacKey is shorter/);
    expect(() => parseServiceSecret(JSON.stringify({ apiJwtPrivateKey: 'secret-but-no-pem' }))).toThrow(/apiJwtPrivateKey is not a PEM/);
    expect(() => parseServiceSecret(JSON.stringify({ huronPersonConfig: 'secret-text' }))).toThrow(/huronPersonConfig is not an object/);
    for (const text of [JSON.stringify({ auditHmacKey: 'short-secret' }), JSON.stringify({ huronPersonConfig: 'secret-text' })]) {
      try {
        parseServiceSecret(text);
      } catch (error) {
        expect((error as Error).message).not.toMatch(/secret-text|short-secret/);
      }
    }
  });

  it('is described by which fields it sets, never their values', () => {
    const values = { ...newServiceSecretValues(), huronPersonConfig: { dataTarget: { endpointConfig: { externalToken: 'very-secret-token' } } } as any };
    const described = JSON.stringify(describeServiceSecret(values));
    expect(described).toContain('dataTarget.endpointConfig.externalToken');
    expect(described).toContain(values.apiJwtKid);
    expect(described).not.toContain('very-secret-token');
    expect(described).not.toContain(values.auditHmacKey);
    expect(described).not.toContain('PRIVATE KEY');
  });

  it('is read only where the environment names it, and missing is an error', async () => {
    expect(await serviceSecretFromEnvironment({}, reader({}))).toEqual({});
    const values = newServiceSecretValues();
    const client = reader({ 'person-lookup/preview/service': JSON.stringify(values) });
    expect(await serviceSecretFromEnvironment({ [SERVICE_SECRET_NAME]: 'person-lookup/preview/service' }, client)).toEqual(values);
    await expect(serviceSecretFromEnvironment({ [SERVICE_SECRET_NAME]: 'nothing' }, client)).rejects.toThrow(/does not exist.*LOOKUP_SERVICE_SECRET/);
  });
});

describe('the services, deployed', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    ServiceProvider.reset();
    delete process.env.LOCAL_OFFLINE;
    delete process.env.API_JWT_PRIVATE_KEY;
    delete process.env.AUDIT_HMAC_KEY;
    delete process.env.API_URL;
  });
  afterEach(() => {
    process.env = { ...saved };
    ServiceProvider.reset();
  });

  it('take their keys and credentials from the secret, once loaded', async () => {
    process.env.API_URL = 'https://api.example';
    expect(() => ServiceProvider.getAuditMasker()).toThrow(/await ServiceProvider.load/);
    const values = { ...newServiceSecretValues(), huronPersonConfig: { dataSource: { person: { endpointConfig: { apiKey: 'k' } } } } as any };
    let reads = 0;
    const read = async () => {
      reads++;
      return values;
    };
    await ServiceProvider.load(read);
    await ServiceProvider.load(read);
    expect(reads).toBe(1);
    expect(ServiceProvider.getApiSettings().key.kid).toBe(values.apiJwtKid);
    expect(ServiceProvider.credentials()).toEqual(values.huronPersonConfig);
    expect(ServiceProvider.getAuditMasker().mask('email', 'bugs@bu.edu')).toMatch(/^hmac:/);
  });

  it('read the secret again after a failure', async () => {
    let attempt = 0;
    const read = async () => {
      if (++attempt === 1) {
        throw new Error('throttled');
      }
      return newServiceSecretValues();
    };
    await expect(ServiceProvider.load(read)).rejects.toThrow('throttled');
    await ServiceProvider.load(read);
    expect(attempt).toBe(2);
  });

  it('refuse made-up keys without a secret', async () => {
    process.env.API_URL = 'https://api.example';
    await ServiceProvider.load(async () => ({}));
    expect(() => ServiceProvider.getApiSettings()).toThrow(/only an offline implementation/);
    expect(() => ServiceProvider.getAuditMasker()).toThrow(/only an offline implementation/);
  });

  it('let the API take its own URL from its requests in Lambda', async () => {
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'person-lookup-test-api';
    await ServiceProvider.load(async () => newServiceSecretValues());
    const event = {
      version: '2.0', routeKey: '$default', rawPath: '/api/v1/orgs', rawQueryString: '', headers: {}, isBase64Encoded: false,
      requestContext: { domainName: 'abc123.lambda-url.us-east-2.on.aws', http: { method: 'GET', path: '/api/v1/orgs' } }
    } as unknown as LambdaFunctionUrlEvent;
    const response = await apiHandler(event);
    expect(response.statusCode).toBe(401);
    expect(process.env.API_URL).toBe('https://abc123.lambda-url.us-east-2.on.aws');
  });
});
