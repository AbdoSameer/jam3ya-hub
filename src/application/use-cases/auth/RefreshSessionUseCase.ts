import { UnauthenticatedError } from '../../../domain/errors/AppError';
import type { Clock } from '../../ports/Clock';
import type { RefreshTokenGenerator } from '../../ports/RefreshTokenGenerator';
import type { RefreshTokenRepository } from '../../ports/repositories/RefreshTokenRepository';
import type { TokenService } from '../../ports/TokenService';
import type { UserRepository } from '../../ports/repositories/UserRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import { REFRESH_TOKEN_TTL_MS, type IssuedSession } from './session';

export interface RefreshSessionInput {
  refreshToken?: string | undefined;
}

export interface RefreshSessionDependencies {
  users: UserRepository;
  refreshTokens: RefreshTokenRepository;
  refreshTokenGenerator: RefreshTokenGenerator;
  tokens: TokenService;
  clock: Clock;
  unitOfWork: UnitOfWork;
}

const INVALID_REFRESH_TOKEN_MESSAGE = 'Refresh token is invalid or expired';

export class RefreshSessionUseCase {
  constructor(private readonly deps: RefreshSessionDependencies) {}

  async execute(input: RefreshSessionInput): Promise<IssuedSession> {
    const raw = input.refreshToken;
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new UnauthenticatedError('Refresh token is missing');
    }
    const currentHash = this.deps.refreshTokenGenerator.hash(raw);

    const rotated = await this.deps.unitOfWork.runInTransaction(async () => {
      const now = this.deps.clock.now();
      const current = await this.deps.refreshTokens.rotate(currentHash, now);
      if (!current) {
        throw new UnauthenticatedError(INVALID_REFRESH_TOKEN_MESSAGE);
      }

      const user = await this.deps.users.findById(current.userId);
      if (!user) {
        throw new UnauthenticatedError(INVALID_REFRESH_TOKEN_MESSAGE);
      }

      const next = this.deps.refreshTokenGenerator.generate();
      const refreshTokenExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);
      await this.deps.refreshTokens.create({
        userId: user.id,
        tokenHash: next.tokenHash,
        expiresAt: refreshTokenExpiresAt,
      });

      return {
        userId: user.id,
        role: user.platformRole,
        refreshToken: next.token,
        refreshTokenExpiresAt,
      };
    });

    // JWT signing is deliberately outside the transaction callback: transaction
    // callbacks may be retried, and signing is an external/non-database effect.
    return {
      accessToken: this.deps.tokens.signAccessToken({
        subject: rotated.userId,
        role: rotated.role,
      }),
      refreshToken: rotated.refreshToken,
      refreshTokenExpiresAt: rotated.refreshTokenExpiresAt,
    };
  }
}
