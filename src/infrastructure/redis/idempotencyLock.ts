import { randomUUID } from 'node:crypto';

import { ServiceUnavailableError } from '../../domain/errors/AppError';
import type { IdempotencyLock } from '../../application/ports/IdempotencyLock';
import { serializeError, type Logger } from '../observability/logger';
import type { RedisClient } from './redisClient';

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

export class RedisIdempotencyLock implements IdempotencyLock {
  constructor(
    private readonly redis: RedisClient,
    private readonly logger: Logger,
  ) {}

  async acquire(key: string, ttlMs: number): Promise<string | null> {
    const token = randomUUID();
    try {
      const result = await this.redis.set(key, token, 'NX', 'PX', ttlMs);
      return result === 'OK' ? token : null;
    } catch (error) {
      this.logger.warn('Idempotency lock store unavailable', {
        error: serializeError(error),
      });
      throw new ServiceUnavailableError('Idempotency lock store is unavailable', error);
    }
  }

  async release(key: string, token: string): Promise<void> {
    try {
      await this.redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (error) {
      this.logger.warn('Failed to release idempotency lock', {
        error: serializeError(error),
      });
    }
  }
}
