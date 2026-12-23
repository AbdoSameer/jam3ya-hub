import type { Request, RequestHandler } from 'express';

import { TooManyRequestsError, ServiceUnavailableError } from '../../../domain/errors/AppError';
import { serializeError, type Logger } from '../../../infrastructure/observability/logger';
import { getCorrelationId } from '../../../infrastructure/observability/requestContext';
import type { RedisClient } from '../../../infrastructure/redis/redisClient';

const INCREMENT_SCRIPT = `
local current = redis.call("incr", KEYS[1])
if current == 1 then
  redis.call("expire", KEYS[1], ARGV[1])
end
return current
`;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const DEFAULT_WINDOW_SECONDS = 60;
const DEFAULT_LIMIT = 120;
const AUTH_PATH_PREFIX = '/api/v1/auth';
const AUTH_LIMIT = 20;

export type RateLimitResolver = (request: Request) => number;
export type FailClosedResolver = (request: Request) => boolean;

export interface RateLimitOptions {
  redis: RedisClient;
  logger: Logger;
  windowSeconds?: number;
  limit?: number | RateLimitResolver;
  /**
   * Requests that must be rejected with 503 when the Redis rate limit store is
   * unavailable. Reads and `/health` default to fail-open.
   */
  failClosed?: FailClosedResolver;
}

export function defaultFailClosed(request: Request): boolean {
  const path = request.originalUrl.split('?')[0] ?? request.path;
  return WRITE_METHODS.has(request.method.toUpperCase()) || path.startsWith(AUTH_PATH_PREFIX);
}

function defaultLimit(request: Request): number {
  const path = request.originalUrl.split('?')[0] ?? request.path;
  return path.startsWith(AUTH_PATH_PREFIX) ? AUTH_LIMIT : DEFAULT_LIMIT;
}

export function rateLimit({
  redis,
  logger,
  windowSeconds = DEFAULT_WINDOW_SECONDS,
  limit = defaultLimit,
  failClosed = defaultFailClosed,
}: RateLimitOptions): RequestHandler {
  const resolveLimit: RateLimitResolver = typeof limit === 'function' ? limit : () => limit;

  return async (request, response, next) => {
    const path = request.originalUrl.split('?')[0] ?? request.path;
    const key = `rl:${request.ip ?? 'unknown'}:${request.method.toUpperCase()}:${path}`;
    const mustFailClosed = failClosed(request);
    const maxRequests = resolveLimit(request);

    try {
      const value = await redis.eval(INCREMENT_SCRIPT, 1, key, windowSeconds);
      const count = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(count)) {
        throw new Error('Rate limit store returned an invalid counter');
      }
      if (count > maxRequests) {
        response.setHeader('Retry-After', String(windowSeconds));
        next(new TooManyRequestsError('Too many requests'));
        return;
      }
      next();
    } catch (error) {
      if (error instanceof TooManyRequestsError) {
        next(error);
        return;
      }
      logger.warn('Rate limit store unavailable', {
        correlationId: getCorrelationId() ?? null,
        method: request.method,
        path,
        failClosed: mustFailClosed,
        error: serializeError(error),
      });
      next(
        mustFailClosed
          ? new ServiceUnavailableError('Rate limiting service is unavailable', error)
          : undefined,
      );
    }
  };
}
