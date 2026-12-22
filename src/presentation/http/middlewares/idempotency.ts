import type { RequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { ConflictError } from '../../../domain/errors/AppError';
import { IdempotencyRecordModel } from '../../../infrastructure/db/models';
import type { RedisClient } from '../../../infrastructure/redis/redisClient';

export function idempotency(redis: RedisClient): RequestHandler {
  return async (req, res, next) => {
    const key = req.header('Idempotency-Key');
    const userId = req.auth?.sub;
    if (!key || !userId) return next();
    const route = `${req.method} ${req.path}`;
    const hash = createHash('sha256')
      .update(JSON.stringify(req.body ?? {}))
      .digest('hex');
    const stored = await IdempotencyRecordModel.findOne({ userId, route, key }).lean().exec();
    if (stored) {
      const response = stored.response as {
        statusCode: number;
        body: unknown;
        requestHash: string;
      };
      if (response.requestHash !== hash)
        return next(new ConflictError('Idempotency key was reused with a different request'));
      res.status(response.statusCode).json(response.body);
      return;
    }
    const lockKey = `idempotency:${userId}:${route}:${key}`;
    const acquired = await redis.set(lockKey, hash, 'NX', 'EX', '30');
    if (acquired !== 'OK')
      return next(new ConflictError('A request with this Idempotency-Key is already in progress'));
    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode < 500)
        void IdempotencyRecordModel.create({
          userId,
          route,
          key,
          requestHash: hash,
          response: { statusCode: res.statusCode, body, requestHash: hash },
          expiresAt: new Date(Date.now() + 86400000),
        }).finally(() => void redis.del(lockKey));
      else void redis.del(lockKey);
      return originalJson(body);
    };
    next();
  };
}
