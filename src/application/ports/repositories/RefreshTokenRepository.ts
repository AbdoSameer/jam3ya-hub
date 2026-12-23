import type { RefreshToken } from '../../../domain/entities/RefreshToken';

export interface CreateRefreshTokenInput {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface RefreshTokenRepository {
  create(input: CreateRefreshTokenInput): Promise<void>;
  /**
   * Atomically revokes an active, unexpired token and returns the token that
   * was revoked. Concurrent rotations of the same token produce one winner.
   */
  rotate(tokenHash: string, now: Date): Promise<RefreshToken | null>;
  revoke(tokenHash: string, now: Date): Promise<void>;
}
