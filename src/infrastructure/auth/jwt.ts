import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import type {
  AccessClaims,
  AccessTokenSubject,
  TokenService,
} from '../../application/ports/TokenService';
import type { PlatformRole } from '../../domain/entities/User';

export const JWT_ISSUER = 'jam3ya-hub';
export const JWT_AUDIENCE = 'jam3ya-hub-api';
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

const ALGORITHM = 'HS256';
const ROLE_VALUES: readonly PlatformRole[] = ['user', 'admin'];

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseJsonPart(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid token');
  }
}

export interface JwtOptions {
  issuer?: string;
  audience?: string;
  ttlSeconds?: number;
}

function sign(
  subject: AccessTokenSubject,
  secret: string,
  {
    issuer = JWT_ISSUER,
    audience = JWT_AUDIENCE,
    ttlSeconds = ACCESS_TOKEN_TTL_SECONDS,
  }: JwtOptions,
): string {
  const header = encode({ alg: ALGORITHM, typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    sub: subject.subject,
    role: subject.role,
    iat: now,
    exp: now + ttlSeconds,
    jti: randomUUID(),
    iss: issuer,
    aud: audience,
  });
  const input = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(input).digest('base64url');
  return `${input}.${signature}`;
}

function verify(
  token: string,
  secret: string,
  { issuer = JWT_ISSUER, audience = JWT_AUDIENCE }: JwtOptions = {},
): AccessClaims {
  if (typeof token !== 'string') {
    throw new Error('Invalid token');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token');
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart || !signaturePart) {
    throw new Error('Invalid token');
  }

  const header = parseJsonPart(headerPart);
  if (!isRecord(header) || header.alg !== ALGORITHM || header.typ !== 'JWT') {
    throw new Error('Invalid token');
  }

  const expected = createHmac('sha256', secret).update(`${headerPart}.${payloadPart}`).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signaturePart, 'base64url');
  } catch {
    throw new Error('Invalid token');
  }
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error('Invalid token');
  }

  const payload = parseJsonPart(payloadPart);
  if (!isRecord(payload)) {
    throw new Error('Invalid token');
  }
  if (
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    typeof payload.role !== 'string' ||
    !ROLE_VALUES.includes(payload.role as PlatformRole) ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    typeof payload.iat !== 'number' ||
    !Number.isFinite(payload.iat) ||
    typeof payload.jti !== 'string' ||
    payload.jti.length === 0 ||
    payload.iss !== issuer ||
    payload.aud !== audience
  ) {
    throw new Error('Invalid token');
  }
  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Expired token');
  }

  return {
    sub: payload.sub,
    role: payload.role as PlatformRole,
    exp: payload.exp,
    iat: payload.iat,
    jti: payload.jti,
    iss: payload.iss,
    aud: payload.aud,
  };
}

export function signAccessToken(
  subject: string,
  role: PlatformRole,
  secret: string,
  ttlSeconds = ACCESS_TOKEN_TTL_SECONDS,
): string {
  return sign({ subject, role }, secret, { ttlSeconds });
}

export function verifyAccessToken(token: string, secret: string): AccessClaims {
  return verify(token, secret);
}

export class Hs256TokenService implements TokenService {
  private readonly secret: string;
  private readonly options: JwtOptions;

  constructor(secret: string, options: JwtOptions = {}) {
    this.secret = secret;
    this.options = options;
  }

  signAccessToken(subject: AccessTokenSubject): string {
    return sign(subject, this.secret, this.options);
  }

  verifyAccessToken(token: string): AccessClaims {
    return verify(token, this.secret, this.options);
  }
}
