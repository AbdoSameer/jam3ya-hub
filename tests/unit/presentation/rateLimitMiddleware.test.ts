import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { RedisClient } from '../../../src/infrastructure/redis/redisClient';
import { createErrorHandler } from '../../../src/presentation/http/middlewares/errorHandler';
import { correlationIdMiddleware } from '../../../src/presentation/http/middlewares/correlationId';
import { defaultFailClosed, rateLimit } from '../../../src/presentation/http/middlewares/rateLimit';
import { createTestLogger } from '../../helpers/testLogger';

const CORRELATION_ID = '550e8400-e29b-41d4-a716-446655440000';

class FakeRateStore {
  readonly calls: unknown[][] = [];
  handler: (...args: unknown[]) => Promise<unknown> = async () => 1;

  async eval(...args: unknown[]): Promise<unknown> {
    this.calls.push(args);
    return this.handler(...args);
  }
}

function buildApp(store: FakeRateStore) {
  const captured = createTestLogger();
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(rateLimit({ redis: store as unknown as RedisClient, logger: captured.logger }));
  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });
  app.get('/api/v1/auth/status', (_request, response) => {
    response.json({ ok: true });
  });
  app.post('/api/v1/auth/login', (_request, response) => {
    response.json({ ok: true });
  });
  app.post('/api/v1/circles', (_request, response) => {
    response.status(201).json({ created: true });
  });
  app.get('/api/v1/circles', (_request, response) => {
    response.json({ items: [] });
  });
  app.use(createErrorHandler(captured.logger));
  return { app, captured };
}

describe('rateLimit middleware', () => {
  it('allows up to the auth limit and rejects the next request with 429 and Retry-After', async () => {
    const store = new FakeRateStore();
    let count = 0;
    store.handler = async () => {
      count += 1;
      return count;
    };
    const { app } = buildApp(store);

    for (let index = 1; index <= 20; index += 1) {
      const response = await request(app).post('/api/v1/auth/login');
      expect(response.status).toBe(200);
    }

    const limited = await request(app)
      .post('/api/v1/auth/login')
      .set('X-Correlation-ID', CORRELATION_ID);
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.body).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests',
      correlationId: CORRELATION_ID,
    });

    expect(store.calls).toHaveLength(21);
    expect(store.calls[0]?.[1]).toBe(1);
    expect(store.calls[0]?.[2]).toMatch(/^rl:.+:POST:\/api\/v1\/auth\/login$/);
    expect(store.calls[0]?.[3]).toBe(60);
    expect(store.calls[0]?.[2]).not.toContain('?');
  });

  it('applies the general limit to non-auth routes and strips the query string', async () => {
    const store = new FakeRateStore();
    store.handler = async () => 121;
    const { app } = buildApp(store);

    const write = await request(app).post('/api/v1/circles?trace=1');
    expect(write.status).toBe(429);
    expect(write.headers['retry-after']).toBe('60');
    expect(store.calls[0]?.[2]).toMatch(/^rl:.+:POST:\/api\/v1\/circles$/);

    const read = await request(app).get('/api/v1/circles?cycleNumber=1');
    expect(read.status).toBe(429);
    expect(store.calls[1]?.[2]).toMatch(/^rl:.+:GET:\/api\/v1\/circles$/);

    store.handler = async () => 120;
    const allowed = await request(app).get('/health');
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ status: 'ok' });
  });

  it('fails closed for auth and write routes and logs the correlation id when the store fails', async () => {
    const store = new FakeRateStore();
    store.handler = async () => {
      throw new Error('redis connection refused');
    };
    const { app, captured } = buildApp(store);

    const auth = await request(app)
      .post('/api/v1/auth/login')
      .set('X-Correlation-ID', CORRELATION_ID);
    expect(auth.status).toBe(503);
    expect(auth.body).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Rate limiting service is unavailable',
      correlationId: CORRELATION_ID,
    });

    const authRead = await request(app)
      .get('/api/v1/auth/status')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440001');
    expect(authRead.status).toBe(503);
    expect(authRead.body.code).toBe('SERVICE_UNAVAILABLE');

    const write = await request(app)
      .post('/api/v1/circles')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440002');
    expect(write.status).toBe(503);
    expect(write.body.code).toBe('SERVICE_UNAVAILABLE');

    const entries = captured
      .entries()
      .filter((entry) => entry.message === 'Rate limit store unavailable');
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      correlationId: CORRELATION_ID,
      method: 'POST',
      path: '/api/v1/auth/login',
      failClosed: true,
      error: { name: 'Error', message: 'redis connection refused' },
    });
    expect(entries[1]).toMatchObject({
      correlationId: '550e8400-e29b-41d4-a716-446655440001',
      method: 'GET',
      path: '/api/v1/auth/status',
      failClosed: true,
    });
    expect(entries[2]).toMatchObject({
      correlationId: '550e8400-e29b-41d4-a716-446655440002',
      method: 'POST',
      path: '/api/v1/circles',
      failClosed: true,
    });
  });

  it('fails open for reads and /health while still logging the store failure', async () => {
    const store = new FakeRateStore();
    store.handler = async () => {
      throw new Error('redis connection refused');
    };
    const { app, captured } = buildApp(store);

    const health = await request(app).get('/health').set('X-Correlation-ID', CORRELATION_ID);
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const read = await request(app)
      .get('/api/v1/circles')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440001');
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ items: [] });

    const entries = captured
      .entries()
      .filter((entry) => entry.message === 'Rate limit store unavailable');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      correlationId: CORRELATION_ID,
      method: 'GET',
      path: '/health',
      failClosed: false,
    });
    expect(entries[1]).toMatchObject({
      correlationId: '550e8400-e29b-41d4-a716-446655440001',
      method: 'GET',
      path: '/api/v1/circles',
      failClosed: false,
    });
  });

  it('treats an invalid counter as a store failure', async () => {
    const store = new FakeRateStore();
    store.handler = async () => 'not-a-number';
    const { app } = buildApp(store);

    const read = await request(app).get('/health');
    expect(read.status).toBe(200);

    const write = await request(app).post('/api/v1/circles');
    expect(write.status).toBe(503);
    expect(write.body.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('classifies paths with the default fail-closed rule', () => {
    const requestFor = (method: string, originalUrl: string) => ({ method, originalUrl }) as never;

    expect(defaultFailClosed(requestFor('POST', '/api/v1/circles'))).toBe(true);
    expect(defaultFailClosed(requestFor('PUT', '/api/v1/circles/c1'))).toBe(true);
    expect(defaultFailClosed(requestFor('PATCH', '/api/v1/circles/c1'))).toBe(true);
    expect(defaultFailClosed(requestFor('DELETE', '/api/v1/circles/c1'))).toBe(true);
    expect(defaultFailClosed(requestFor('POST', '/api/v1/auth/refresh'))).toBe(true);
    expect(defaultFailClosed(requestFor('GET', '/api/v1/auth/status'))).toBe(true);
    expect(defaultFailClosed(requestFor('GET', '/api/v1/circles'))).toBe(false);
    expect(defaultFailClosed(requestFor('GET', '/health'))).toBe(false);
  });
});
