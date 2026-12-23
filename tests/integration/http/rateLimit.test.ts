import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  closeRedisClient,
  createRedisClient,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import { createHttpTestApi } from '../../helpers/httpApi';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger } from '../../helpers/testLogger';

describe('HTTP rate limiting', () => {
  let redisServer: RedisTestServer;
  let redis: RedisClient;
  let rawRedis: Redis;

  beforeAll(async () => {
    redisServer = await setupRedisTestServer();
    redis = createRedisClient(redisServer.url, undefined);
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
  });

  beforeEach(async () => {
    await rawRedis.flushdb();
  });

  afterAll(async () => {
    await rawRedis.quit();
    await closeRedisClient(redis);
    await redisServer.stop();
  });

  it('enforces the auth limit against Redis and isolates buckets by method and path', async () => {
    const api = createHttpTestApi({ redis });

    for (let index = 0; index < 20; index += 1) {
      const response = await request(api.app).post('/api/v1/auth/refresh');
      expect(response.status).toBe(401);
    }

    const limited = await request(api.app).post('/api/v1/auth/refresh');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.body).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests',
      correlationId: expect.any(String),
    });

    const keys = await rawRedis.keys('rl:*');
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/:POST:\/api\/v1\/auth\/refresh$/);
    const ttl = await rawRedis.ttl(keys[0] as string);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    expect(await rawRedis.get(keys[0] as string)).toBe('21');

    const health = await request(api.app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });
    expect(await rawRedis.keys('rl:*')).toHaveLength(2);
  });

  it('fails closed on auth and write routes when Redis is unavailable while /health still works', async () => {
    const failingRedis = {
      eval: async () => {
        throw new Error('redis unavailable');
      },
    } as unknown as RedisClient;
    const captured = createTestLogger();
    const api = createHttpTestApi({ redis: failingRedis, logger: captured.logger });

    const auth = await request(api.app)
      .post('/api/v1/auth/login')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440000');
    expect(auth.status).toBe(503);
    expect(auth.body).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Rate limiting service is unavailable',
      correlationId: '550e8400-e29b-41d4-a716-446655440000',
    });

    const write = await request(api.app).post('/api/v1/circles');
    expect(write.status).toBe(503);
    expect(write.body.code).toBe('SERVICE_UNAVAILABLE');

    const health = await request(api.app)
      .get('/health')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440001');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const read = await request(api.app).get('/api/v1/circles/aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(read.status).toBe(401);

    const logs = captured
      .entries()
      .filter((entry) => entry.message === 'Rate limit store unavailable');
    expect(logs).toHaveLength(4);
    expect(logs[0]).toMatchObject({
      correlationId: '550e8400-e29b-41d4-a716-446655440000',
      method: 'POST',
      path: '/api/v1/auth/login',
      failClosed: true,
    });
    expect(logs[2]).toMatchObject({
      correlationId: '550e8400-e29b-41d4-a716-446655440001',
      method: 'GET',
      path: '/health',
      failClosed: false,
    });
    expect(logs[3]).toMatchObject({
      method: 'GET',
      path: '/api/v1/circles/aaaaaaaaaaaaaaaaaaaaaaaa',
      failClosed: false,
    });
  });
});
