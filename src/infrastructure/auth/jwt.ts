import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export interface AccessClaims {
  sub: string;
  role: string;
  exp: number;
  iat: number;
  jti: string;
}
const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export function signAccessToken(
  subject: string,
  role: string,
  secret: string,
  ttlSeconds = 900,
): string {
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    sub: subject,
    role,
    iat: now,
    exp: now + ttlSeconds,
    jti: randomUUID(),
  });
  const input = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(input).digest('base64url');
  return `${input}.${signature}`;
}

export function verifyAccessToken(token: string, secret: string): AccessClaims {
  const [header, payload, signature] = token.split('.');
  if (!header || !payload || !signature) throw new Error('Invalid token');
  const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
    throw new Error('Invalid token');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as AccessClaims;
  if (claims.exp <= Math.floor(Date.now() / 1000) || typeof claims.sub !== 'string')
    throw new Error('Expired token');
  return claims;
}
