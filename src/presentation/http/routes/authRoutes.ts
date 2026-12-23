import { Router, type Response } from 'express';
import { z } from 'zod';

import type { IssuedSession } from '../../../application/use-cases/auth/session';
import type { LoginUseCase } from '../../../application/use-cases/auth/LoginUseCase';
import type { LogoutUseCase } from '../../../application/use-cases/auth/LogoutUseCase';
import type { RefreshSessionUseCase } from '../../../application/use-cases/auth/RefreshSessionUseCase';
import type { RegisterUseCase } from '../../../application/use-cases/auth/RegisterUseCase';
import { UnauthenticatedError } from '../../../domain/errors/AppError';
import { validateBody } from '../middlewares/validation';

export const REFRESH_TOKEN_COOKIE = 'refresh_token';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

const credentialsBody = z
  .object({
    email: z.string(),
    password: z.string(),
  })
  .strict();

export interface AuthRouteDependencies {
  register: RegisterUseCase;
  login: LoginUseCase;
  refreshSession: RefreshSessionUseCase;
  logout: LogoutUseCase;
  /** True only in production; tests and local HTTP use non-secure cookies. */
  cookieSecure: boolean;
}

function refreshTokenFromRequest(cookies: unknown): string | undefined {
  if (typeof cookies !== 'object' || cookies === null) {
    return undefined;
  }
  const value = (cookies as Record<string, unknown>)[REFRESH_TOKEN_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function refreshCookieOptions(secure: boolean, expires?: Date) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    path: REFRESH_COOKIE_PATH,
    ...(expires ? { expires } : {}),
  };
}

function setRefreshCookie(response: Response, secure: boolean, session: IssuedSession): void {
  response.cookie(
    REFRESH_TOKEN_COOKIE,
    session.refreshToken,
    refreshCookieOptions(secure, session.refreshTokenExpiresAt),
  );
}

function clearRefreshCookie(response: Response, secure: boolean): void {
  response.clearCookie(REFRESH_TOKEN_COOKIE, refreshCookieOptions(secure));
}

export function createAuthRouter(deps: AuthRouteDependencies): Router {
  const router = Router();

  router.post('/register', validateBody(credentialsBody), async (request, response, next) => {
    try {
      const result = await deps.register.execute({
        email: request.body.email as string,
        password: request.body.password as string,
      });
      response.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', validateBody(credentialsBody), async (request, response, next) => {
    try {
      const session = await deps.login.execute({
        email: request.body.email as string,
        password: request.body.password as string,
      });
      setRefreshCookie(response, deps.cookieSecure, session);
      response.status(200).json({ accessToken: session.accessToken });
    } catch (error) {
      next(error);
    }
  });

  router.post('/refresh', async (request, response, next) => {
    try {
      const session = await deps.refreshSession.execute({
        refreshToken: refreshTokenFromRequest(request.cookies),
      });
      setRefreshCookie(response, deps.cookieSecure, session);
      response.status(200).json({ accessToken: session.accessToken });
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        clearRefreshCookie(response, deps.cookieSecure);
      }
      next(error);
    }
  });

  router.post('/logout', async (request, response, next) => {
    try {
      await deps.logout.execute({
        refreshToken: refreshTokenFromRequest(request.cookies),
      });
      clearRefreshCookie(response, deps.cookieSecure);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
