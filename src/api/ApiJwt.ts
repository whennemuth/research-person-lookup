/**
 * The API's JWTs: issued by the token exchange, verified on every API call with the public key alone (no table read).
 * ES256 (ECDSA P-256 with SHA-256), signed with Node's crypto, with `kid` in the header so the key can be rotated.
 * Verification takes only ES256 and only the configured key id, so a token can't choose its own algorithm or key.
 */
import { KeyObject, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'crypto';

export type ApiClaims = {
  /** The API token's owner (their buPrincipal) */
  sub: string;
  /** The API token's id: the rate limit counts by it */
  tid: string;
  /** The owner's roles when the JWT was issued */
  roles: string[];
  iat: number;
  exp: number;
  iss: string;
  aud: string;
};

export type ApiSigningKey = { kid: string; privateKey: KeyObject; publicKey: KeyObject };

/** A key pair for the API's JWTs (a local run makes one at start-up; deployed, the service's secret holds it) */
export const generateSigningKey = (kid: string): ApiSigningKey => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { kid, privateKey, publicKey };
};

/** A key pair from PEM text (the service's secret) */
export const signingKeyFromPem = (kid: string, privatePem: string, publicPem?: string): ApiSigningKey => {
  const privateKey = createPrivateKey(privatePem);
  return { kid, privateKey, publicKey: publicPem ? createPublicKey(publicPem) : createPublicKey(privateKey) };
};

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export const signApiJwt = (claims: ApiClaims, key: Pick<ApiSigningKey, 'kid' | 'privateKey'>): string => {
  const signingInput = `${encode({ alg: 'ES256', typ: 'JWT', kid: key.kid })}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(signingInput), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${signature.toString('base64url')}`;
};

/** Why a JWT was refused: said to the caller, so it names no key or value */
export class JwtRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JwtRejected';
  }
}

/** Allowance for clocks a little apart */
export const CLOCK_SKEW_SECONDS = 30;

const decode = (part: string): any => {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new JwtRejected('The JWT is malformed');
  }
};

/** The claims of a JWT this service signed for this audience, still in date; else JwtRejected */
export const verifyApiJwt = (
  jwt: string, key: Pick<ApiSigningKey, 'kid' | 'publicKey'>, expected: { iss: string; aud: string }, now: number = Date.now()
): ApiClaims => {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    throw new JwtRejected('The JWT is malformed');
  }
  const header = decode(parts[0]);
  if (header?.alg !== 'ES256' || header?.kid !== key.kid) {
    throw new JwtRejected('The JWT was not signed by this service');
  }
  const signed = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key: key.publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(parts[2], 'base64url'));
  if (!signed) {
    throw new JwtRejected('The JWT was not signed by this service');
  }
  const claims = decode(parts[1]) as ApiClaims;
  const seconds = Math.floor(now / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS <= seconds) {
    throw new JwtRejected('The JWT has expired: exchange the API token for a new one');
  }
  if (claims.iss !== expected.iss || claims.aud !== expected.aud) {
    throw new JwtRejected('The JWT is not for this API');
  }
  if (typeof claims.sub !== 'string' || typeof claims.tid !== 'string' || !Array.isArray(claims.roles)) {
    throw new JwtRejected('The JWT is malformed');
  }
  return claims;
};
