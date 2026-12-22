import type { RequestHandler } from 'express';
import { UnauthenticatedError } from '../../../domain/errors/AppError';
import { verifyAccessToken, type AccessClaims } from '../../../infrastructure/auth/jwt';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

export function authGuard(secret: string): RequestHandler {
  return (req, _res, next) => {
    try {
      const header = req.header('authorization');
      if (!header?.startsWith('Bearer ')) throw new Error();
      req.auth = verifyAccessToken(header.slice(7), secret);
      next();
    } catch {
      next(new UnauthenticatedError());
    }
  };
}
