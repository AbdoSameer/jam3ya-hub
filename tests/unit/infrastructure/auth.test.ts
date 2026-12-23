import { createHash, createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  Hs256TokenService,
  JWT_AUDIENCE,
  JWT_ISSUER,
  signAccessToken,
  verifyAccessToken,
} from '../../../src/infrastructure/auth/jwt';
import {
  hashPassword,
  ScryptPasswordHasher,
  verifyPassword,
} from '../../../src/infrastructure/auth/password';
import { CryptoRefreshTokenGenerator } from '../../../src/infrastructure/auth/refreshTokenGenerator';

const SECRET = 'unit-test-secret-with-at-least-32-characters';
const OTHER_SECRET = 'another-unit-test-secret-with-32-characters';

function decodePart(token: string, index: number): unknown {
  const part = token.split('.')[index];
  if (!part) {
    throw new Error('Missing token part');
  }
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function craftToken(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

describe('access tokens', () => {
  it('signs pinned HS256 claims with issuer, audience, jti and expiry', () => {
    const before = Math.floor(Date.now() / 1000);
    const token = signAccessToken('user-1', 'user', SECRET);
    const after = Math.floor(Date.now() / 1000);

    expect(decodePart(token, 0)).toEqual({ alg: 'HS256', typ: 'JWT' });
    const claims = verifyAccessToken(token, SECRET);
    expect(claims).toMatchObject({
      sub: 'user-1',
      role: 'user',
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
    });
    expect(claims.exp - claims.iat).toBe(15 * 60);
    expect(claims.iat).toBeGreaterThanOrEqual(before);
    expect(claims.iat).toBeLessThanOrEqual(after);
    expect(claims.exp).toBeGreaterThanOrEqual(before + 900);
    expect(claims.jti.length).toBeGreaterThan(10);
    expect(verifyAccessToken(token, SECRET).jti).toBe(claims.jti);
    const secondToken = signAccessToken('user-1', 'user', SECRET);
    expect(verifyAccessToken(secondToken, SECRET).jti).not.toBe(claims.jti);
  });

  it('rejects a signature made with another secret or tampered payload', () => {
    const token = signAccessToken('user-1', 'user', SECRET);
    expect(() => verifyAccessToken(token, OTHER_SECRET)).toThrow('Invalid token');

    const [header, , signature] = token.split('.') as [string, string, string];
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...(decodePart(token, 1) as object), role: 'admin' }),
    ).toString('base64url');
    expect(() => verifyAccessToken(`${header}.${tamperedPayload}.${signature}`, SECRET)).toThrow(
      'Invalid token',
    );
  });

  it('rejects expired tokens', () => {
    const token = signAccessToken('user-1', 'user', SECRET, -10);
    expect(() => verifyAccessToken(token, SECRET)).toThrow('Expired token');
  });

  it('rejects the alg none header', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: 'u',
        role: 'user',
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        exp: 9e9,
        iat: 1,
        jti: 'x',
      }),
    ).toString('base64url');
    expect(() => verifyAccessToken(`${header}.${payload}.`, SECRET)).toThrow('Invalid token');
  });

  it('rejects wrong issuer, audience, role or missing jti', () => {
    const now = Math.floor(Date.now() / 1000);
    const base = {
      sub: 'user-1',
      role: 'user',
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
      iat: now,
      exp: now + 900,
      jti: 'jti-1',
    };
    expect(() =>
      verifyAccessToken(craftToken({ ...base, iss: 'other' }, SECRET), SECRET),
    ).toThrow();
    expect(() =>
      verifyAccessToken(craftToken({ ...base, aud: 'other' }, SECRET), SECRET),
    ).toThrow();
    expect(() =>
      verifyAccessToken(craftToken({ ...base, role: 'owner' }, SECRET), SECRET),
    ).toThrow();
    expect(() =>
      verifyAccessToken(craftToken({ ...base, jti: undefined }, SECRET), SECRET),
    ).toThrow();
    expect(verifyAccessToken(craftToken(base, SECRET), SECRET).sub).toBe('user-1');
  });

  it('supports a custom issuer, audience and TTL through Hs256TokenService', () => {
    const service = new Hs256TokenService(SECRET, {
      issuer: 'custom-issuer',
      audience: 'custom-audience',
      ttlSeconds: 60,
    });
    const token = service.signAccessToken({ subject: 'admin-1', role: 'admin' });
    expect(service.verifyAccessToken(token)).toMatchObject({
      sub: 'admin-1',
      role: 'admin',
      iss: 'custom-issuer',
      aud: 'custom-audience',
    });
    expect(() => verifyAccessToken(token, SECRET)).toThrow('Invalid token');
  });
});

describe('password hashing', () => {
  it('hashes with a random salt and verifies the original password only', async () => {
    const first = await hashPassword('correct horse battery');
    const second = await hashPassword('correct horse battery');

    expect(first).not.toBe(second);
    expect(first.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', first)).toBe(true);
    expect(await verifyPassword('wrong horse battery', first)).toBe(false);
  });

  it('rejects malformed or unsupported hashes without throwing', async () => {
    expect(await verifyPassword('password', '')).toBe(false);
    expect(await verifyPassword('password', 'bcrypt$abc$def')).toBe(false);
    expect(await verifyPassword('password', 'scrypt$salt$not-hex')).toBe(false);
    expect(await verifyPassword('password', `scrypt$salt$${'ab'.repeat(8)}`)).toBe(false);
  });

  it('exposes the hasher port adapter', async () => {
    const hasher = new ScryptPasswordHasher();
    const hash = await hasher.hash('another-password');
    expect(await hasher.verify('another-password', hash)).toBe(true);
    expect(await hasher.verify('different-password', hash)).toBe(false);
  });
});

describe('refresh tokens', () => {
  it('generates opaque high-entropy tokens stored as sha256 hashes', () => {
    const generator = new CryptoRefreshTokenGenerator();
    const first = generator.generate();
    const second = generator.generate();

    expect(first.token).not.toBe(second.token);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{64,}$/);
    expect(first.tokenHash).toBe(createHash('sha256').update(first.token).digest('hex'));
    expect(first.tokenHash).not.toContain(first.token);
    expect(generator.hash(first.token)).toBe(first.tokenHash);
    expect(randomBytes(48).toString('base64url')).toHaveLength(64);
  });
});
