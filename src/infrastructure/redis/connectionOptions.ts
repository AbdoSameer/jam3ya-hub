import type { ConnectionOptions } from 'bullmq';

/**
 * Converts REDIS_URL into BullMQ connection options. Workers require
 * `maxRetriesPerRequest: null`; queues and producers use a finite retry limit
 * so API requests fail fast when Redis is unavailable.
 */
export function parseRedisConnection(url: string): ConnectionOptions {
  const parsed = new URL(url);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must use the redis:// or rediss:// protocol');
  }
  const dbPath = parsed.pathname.replace(/^\//, '');
  const options: ConnectionOptions = {
    host: parsed.hostname,
    port: parsed.port.length > 0 ? Number(parsed.port) : 6379,
  };
  if (parsed.username.length > 0) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password.length > 0) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (dbPath.length > 0) {
    options.db = Number(dbPath);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }
  return options;
}

export function queueConnection(url: string): ConnectionOptions {
  return { ...parseRedisConnection(url), maxRetriesPerRequest: 1 };
}

export function workerConnection(url: string): ConnectionOptions {
  return { ...parseRedisConnection(url), maxRetriesPerRequest: null };
}
