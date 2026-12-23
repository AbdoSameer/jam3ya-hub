import { describe, expect, it } from 'vitest';

import type { RefreshTokenGenerator } from '../../../src/application/ports/RefreshTokenGenerator';
import { LoginUseCase } from '../../../src/application/use-cases/auth/LoginUseCase';
import { LogoutUseCase } from '../../../src/application/use-cases/auth/LogoutUseCase';
import { RefreshSessionUseCase } from '../../../src/application/use-cases/auth/RefreshSessionUseCase';
import { RegisterUseCase } from '../../../src/application/use-cases/auth/RegisterUseCase';
import { REFRESH_TOKEN_TTL_MS } from '../../../src/application/use-cases/auth/session';
import { Hs256TokenService } from '../../../src/infrastructure/auth/jwt';
import { expectAppError } from '../../helpers/assertions';
import { createTestContext, type TestContext } from '../../helpers/inMemoryRepositories';

const SECRET = 'unit-test-secret-with-at-least-32-characters';
const NOW = new Date('2026-01-01T10:00:00.000Z');

const fastHasher = {
  async hash(password: string): Promise<string> {
    return `hashed:${password}`;
  },
  async verify(password: string, encoded: string): Promise<boolean> {
    return encoded === `hashed:${password}`;
  },
};

class FakeRefreshTokenGenerator implements RefreshTokenGenerator {
  private count = 0;

  generate(): { token: string; tokenHash: string } {
    this.count += 1;
    const token = `refresh-token-${this.count}`;
    return { token, tokenHash: this.hash(token) };
  }

  hash(token: string): string {
    return `hash:${token}`;
  }
}

interface AuthContext extends TestContext {
  tokens: Hs256TokenService;
  refreshTokenGenerator: FakeRefreshTokenGenerator;
}

function createAuthContext(): AuthContext {
  return {
    ...createTestContext(),
    tokens: new Hs256TokenService(SECRET),
    refreshTokenGenerator: new FakeRefreshTokenGenerator(),
  };
}

function buildUseCases(context: AuthContext) {
  return {
    register: new RegisterUseCase({
      users: context.users,
      passwordHasher: fastHasher,
      clock: context.clock,
      ids: context.ids,
    }),
    login: new LoginUseCase({
      users: context.users,
      refreshTokens: context.refreshTokens,
      passwordHasher: fastHasher,
      refreshTokenGenerator: context.refreshTokenGenerator,
      tokens: context.tokens,
      clock: context.clock,
    }),
    refresh: new RefreshSessionUseCase({
      users: context.users,
      refreshTokens: context.refreshTokens,
      refreshTokenGenerator: context.refreshTokenGenerator,
      tokens: context.tokens,
      clock: context.clock,
      unitOfWork: context.unitOfWork,
    }),
    logout: new LogoutUseCase({
      refreshTokens: context.refreshTokens,
      refreshTokenGenerator: context.refreshTokenGenerator,
      clock: context.clock,
    }),
  };
}

describe('auth use cases', () => {
  it('registers a normalized email with a hashed password and no role escalation', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);

    const result = await useCases.register.execute({
      email: '  Member@Example.com ',
      password: 'correct horse battery',
    });

    expect(result.user).toEqual({
      id: expect.any(String),
      email: 'member@example.com',
      platformRole: 'user',
    });
    expect(Object.keys(result.user).sort()).toEqual(['email', 'id', 'platformRole']);
    const stored = await context.users.findByEmail('member@example.com');
    expect(stored).toMatchObject({
      email: 'member@example.com',
      passwordHash: 'hashed:correct horse battery',
      platformRole: 'user',
    });
    expect(JSON.stringify(result)).not.toContain('hashed:');
  });

  it('rejects duplicate emails and invalid credentials input', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    await useCases.register.execute({ email: 'member@example.com', password: 'password-1' });

    await expectAppError(
      useCases.register.execute({ email: 'MEMBER@example.com', password: 'password-2' }),
      { statusCode: 409, code: 'CONFLICT', message: 'Email is already registered' },
    );
    await expectAppError(
      useCases.register.execute({ email: 'not-an-email', password: 'password-1' }),
      { statusCode: 400, code: 'BAD_REQUEST' },
    );
    await expectAppError(
      useCases.register.execute({ email: 'other@example.com', password: 'short' }),
      { statusCode: 400, code: 'BAD_REQUEST' },
    );
  });

  it('logs in with valid credentials and stores only the refresh token hash', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    const registered = await useCases.register.execute({
      email: 'member@example.com',
      password: 'password-1',
    });

    const session = await useCases.login.execute({
      email: ' MEMBER@example.com ',
      password: 'password-1',
    });

    expect(session.accessToken).toEqual(expect.any(String));
    expect(session.refreshToken).toBe('refresh-token-1');
    expect(session.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + REFRESH_TOKEN_TTL_MS));
    const claims = context.tokens.verifyAccessToken(session.accessToken);
    expect(claims).toMatchObject({ sub: registered.user.id, role: 'user' });
    expect(claims.exp - claims.iat).toBe(15 * 60);
    const stored = context.refreshTokens.all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ userId: registered.user.id, revokedAt: null });
    expect(stored[0]?.tokenHash).not.toBe(session.refreshToken);
    expect(stored[0]?.tokenHash).toBe(`hash:${session.refreshToken}`);
  });

  it('rejects wrong passwords and unknown emails with the same unauthenticated error', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    await useCases.register.execute({ email: 'member@example.com', password: 'password-1' });

    for (const input of [
      { email: 'member@example.com', password: 'wrong-password' },
      { email: 'missing@example.com', password: 'password-1' },
      { email: 'not-an-email', password: 'password-1' },
      { email: 'member@example.com', password: '' },
    ]) {
      await expectAppError(useCases.login.execute(input), {
        statusCode: 401,
        code: 'UNAUTHENTICATED',
        message: 'Invalid email or password',
      });
    }
  });

  it('rotates refresh tokens, rejects reuse and issues a fresh access token', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    await useCases.register.execute({ email: 'member@example.com', password: 'password-1' });
    const first = await useCases.login.execute({
      email: 'member@example.com',
      password: 'password-1',
    });

    context.clock.advance(1_000);
    const second = await useCases.refresh.execute({ refreshToken: first.refreshToken });
    expect(second.refreshToken).toBe('refresh-token-2');
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.accessToken).not.toBe(first.accessToken);
    expect(second.refreshTokenExpiresAt).toEqual(
      new Date(NOW.getTime() + 1_000 + REFRESH_TOKEN_TTL_MS),
    );
    expect(context.refreshTokens.all()).toEqual([
      expect.objectContaining({
        tokenHash: `hash:${first.refreshToken}`,
        revokedAt: new Date(NOW.getTime() + 1_000),
      }),
      expect.objectContaining({ tokenHash: `hash:${second.refreshToken}`, revokedAt: null }),
    ]);

    await expectAppError(useCases.refresh.execute({ refreshToken: first.refreshToken }), {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Refresh token is invalid or expired',
    });
    await expectAppError(useCases.refresh.execute({}), {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Refresh token is missing',
    });
  });

  it('rejects expired refresh tokens', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    await useCases.register.execute({ email: 'member@example.com', password: 'password-1' });
    const session = await useCases.login.execute({
      email: 'member@example.com',
      password: 'password-1',
    });

    context.clock.advance(REFRESH_TOKEN_TTL_MS + 1);
    await expectAppError(useCases.refresh.execute({ refreshToken: session.refreshToken }), {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Refresh token is invalid or expired',
    });
  });

  it('revokes the refresh token on logout idempotently', async () => {
    const context = createAuthContext();
    const useCases = buildUseCases(context);
    await useCases.register.execute({ email: 'member@example.com', password: 'password-1' });
    const session = await useCases.login.execute({
      email: 'member@example.com',
      password: 'password-1',
    });

    await useCases.logout.execute({ refreshToken: session.refreshToken });
    await useCases.logout.execute({ refreshToken: session.refreshToken });
    expect(context.refreshTokens.all()[0]?.revokedAt).toEqual(NOW);
    await expectAppError(useCases.refresh.execute({ refreshToken: session.refreshToken }), {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Refresh token is invalid or expired',
    });
    await expect(useCases.logout.execute({})).resolves.toBeUndefined();
  });
});
