import type { RequestHandler } from 'express';

import type { AccessClaims, TokenService } from '../../../application/ports/TokenService';
import { UnauthenticatedError } from '../../../domain/errors/AppError';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

/**
 * Verifies the access token from the Authorization header only. Tokens in
 * query strings or cookies are never accepted for API or stream access.
 */
export function authGuard(tokens: TokenService): RequestHandler {
  return (request, _response, next) => {
    const header = request.header('authorization');
    if (!header) {
      next(new UnauthenticatedError());
      return;
    }
    const match = BEARER_PATTERN.exec(header.trim());
    const token = match?.[1];
    if (!token) {
      next(new UnauthenticatedError());
      return;
    }
    try {
      request.auth = tokens.verifyAccessToken(token);
      next();
    } catch {
      next(new UnauthenticatedError());
    }
  };
}
