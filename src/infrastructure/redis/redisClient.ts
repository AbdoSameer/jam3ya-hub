import Redis from 'ioredis';

import { serializeError, type Logger } from '../observability/logger';

export interface RedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  del(key: string): Promise<number>;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  publish(channel: string, message: string): Promise<number>;
  subscribe(...channels: string[]): Promise<unknown>;
  unsubscribe(...channels: string[]): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  ping(): Promise<string>;
  quit(): Promise<unknown>;
  disconnect(): void;
}

function createClient(url: string, logger?: Logger): RedisClient {
  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: true,
    connectTimeout: 5_000,
    retryStrategy: (times) => Math.min(times * 200, 2_000),
  });

  client.on('error', (error) => {
    logger?.warn('Redis connection error', { error: serializeError(error) });
  });

  return client as unknown as RedisClient;
}

export function createRedisClient(url: string, logger?: Logger): RedisClient {
  return createClient(url, logger);
}

/**
 * BullMQ blocking workers and Redis Pub/Sub subscriptions need their own
 * connections; sharing the command client would block ordinary commands.
 */
export function createRedisSubscriber(url: string, logger?: Logger): RedisClient {
  return createClient(url, logger);
}

export async function closeRedisClient(client: RedisClient): Promise<void> {
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}
