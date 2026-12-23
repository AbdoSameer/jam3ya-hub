import type { PlatformRole } from '../../domain/entities/User';

export interface AccessClaims {
  sub: string;
  role: PlatformRole;
  exp: number;
  iat: number;
  jti: string;
  iss: string;
  aud: string;
}

export interface AccessTokenSubject {
  subject: string;
  role: PlatformRole;
}

export interface TokenService {
  signAccessToken(subject: AccessTokenSubject): string;
  verifyAccessToken(token: string): AccessClaims;
}
