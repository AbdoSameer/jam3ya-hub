import type { Clock } from '../../ports/Clock';
import type { RefreshTokenGenerator } from '../../ports/RefreshTokenGenerator';
import type { RefreshTokenRepository } from '../../ports/repositories/RefreshTokenRepository';

export interface LogoutInput {
  refreshToken?: string | undefined;
}

export interface LogoutDependencies {
  refreshTokens: RefreshTokenRepository;
  refreshTokenGenerator: RefreshTokenGenerator;
  clock: Clock;
}

export class LogoutUseCase {
  constructor(private readonly deps: LogoutDependencies) {}

  async execute(input: LogoutInput): Promise<void> {
    const raw = input.refreshToken;
    if (typeof raw !== 'string' || raw.length === 0) {
      return;
    }
    await this.deps.refreshTokens.revoke(
      this.deps.refreshTokenGenerator.hash(raw),
      this.deps.clock.now(),
    );
  }
}
