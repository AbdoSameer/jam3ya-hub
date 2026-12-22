import type { RequestHandler } from 'express';
import { TooManyRequestsError, ServiceUnavailableError } from '../../../domain/errors/AppError';
import type { RedisClient } from '../../../infrastructure/redis/redisClient';
import type { Logger } from '../../../infrastructure/observability/logger';

export function rateLimit(
  redis: RedisClient,
  logger: Logger,
  failClosed: boolean,
  limit = 60,
): RequestHandler {
  return async (req, _res, next) => {
    const key = `rl:${req.ip}:${req.method}:${req.path}`;
    try {
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, 60);
      if (count > limit) throw new TooManyRequestsError('Too many requests');
      next();
    } catch (error) {
      if (error instanceof TooManyRequestsError) return next(error);
      logger.warn('Redis unavailable for rate limiting', { path: req.path, failClosed });
      next(
        failClosed
          ? new ServiceUnavailableError('Rate limiting service is unavailable')
          : undefined,
      );
    }
  };
}
