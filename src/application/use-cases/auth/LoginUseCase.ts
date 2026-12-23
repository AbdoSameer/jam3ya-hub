import { UnauthenticatedError } from '../../../domain/errors/AppError';
import type { Clock } from '../../ports/Clock';
import type { PasswordHasher } from '../../ports/PasswordHasher';
import type { RefreshTokenGenerator } from '../../ports/RefreshTokenGenerator';
import type { RefreshTokenRepository } from '../../ports/repositories/RefreshTokenRepository';
import type { TokenService } from '../../ports/TokenService';
import type { UserRepository } from '../../ports/repositories/UserRepository';
import { normalizeEmail } from './authInput';
import { REFRESH_TOKEN_TTL_MS, type IssuedSession } from './session';

export interface LoginInput {
  email: string;
  password: string;
}

export interface LoginDependencies {
  users: UserRepository;
  refreshTokens: RefreshTokenRepository;
  passwordHasher: PasswordHasher;
  refreshTokenGenerator: RefreshTokenGenerator;
  tokens: TokenService;
  clock: Clock;
}

const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

export class LoginUseCase {
  constructor(private readonly deps: LoginDependencies) {}

  async execute(input: LoginInput): Promise<IssuedSession> {
    let email: string;
    try {
      email = normalizeEmail(input.email);
    } catch {
      throw new UnauthenticatedError(INVALID_CREDENTIALS_MESSAGE);
    }
    if (typeof input.password !== 'string' || input.password.length === 0) {
      throw new UnauthenticatedError(INVALID_CREDENTIALS_MESSAGE);
    }

    const user = await this.deps.users.findByEmail(email);
    if (!user) {
      throw new UnauthenticatedError(INVALID_CREDENTIALS_MESSAGE);
    }
    const valid = await this.deps.passwordHasher.verify(input.password, user.passwordHash);
    if (!valid) {
      throw new UnauthenticatedError(INVALID_CREDENTIALS_MESSAGE);
    }

    const refresh = this.deps.refreshTokenGenerator.generate();
    const refreshTokenExpiresAt = new Date(this.deps.clock.now().getTime() + REFRESH_TOKEN_TTL_MS);
    await this.deps.refreshTokens.create({
      userId: user.id,
      tokenHash: refresh.tokenHash,
      expiresAt: refreshTokenExpiresAt,
    });

    return {
      accessToken: this.deps.tokens.signAccessToken({
        subject: user.id,
        role: user.platformRole,
      }),
      refreshToken: refresh.token,
      refreshTokenExpiresAt,
    };
  }
}
