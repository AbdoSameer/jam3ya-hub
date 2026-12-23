import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { IdempotencyLock } from '../../../src/application/ports/IdempotencyLock';
import { ServiceUnavailableError } from '../../../src/domain/errors/AppError';
import { createErrorHandler } from '../../../src/presentation/http/middlewares/errorHandler';
import { correlationIdMiddleware } from '../../../src/presentation/http/middlewares/correlationId';
import {
  canonicalJson,
  hashRequestBody,
  idempotencyRoute,
  requireIdempotency,
} from '../../../src/presentation/http/middlewares/idempotency';
import { createLogger } from '../../../src/infrastructure/observability/logger';

class RecordingLock implements IdempotencyLock {
  readonly acquires: Array<{ key: string; ttlMs: number }> = [];
  readonly releases: Array<{ key: string; token: string }> = [];
  acquireResult: string | null = 'token-1';
  acquireError: unknown = null;
  releaseCalls = 0;

  async acquire(key: string, ttlMs: number): Promise<string | null> {
    this.acquires.push({ key, ttlMs });
    if (this.acquireError !== null) {
      throw this.acquireError;
    }
    return this.acquireResult;
  }

  async release(key: string, token: string): Promise<void> {
    this.releaseCalls += 1;
    this.releases.push({ key, token });
  }
}

function buildApp(lock: IdempotencyLock, userId: string | null = 'user-1') {
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(express.json());
  app.use((req, _res, next) => {
    if (userId !== null) {
      req.auth = {
        sub: userId,
        role: 'user',
        exp: Math.floor(Date.now() / 1000) + 900,
        iat: Math.floor(Date.now() / 1000),
        jti: 'jti-1',
        iss: 'jam3ya-hub',
        aud: 'jam3ya-hub-api',
      };
    }
    next();
  });
  app.post(
    '/api/v1/circles/:circleId/payments',
    requireIdempotency({ lock, ttlMs: 12_345 }),
    (req, res, next) => {
      if (req.body.outcome === 'fail') {
        next(new Error('handler failure'));
        return;
      }
      res.status(201).json({
        idempotency: req.idempotency,
        received: req.body,
      });
    },
  );
  app.use(createErrorHandler(createLogger({ silent: true })));
  return app;
}

describe('idempotency middleware helpers', () => {
  it('canonicalizes object keys recursively while preserving array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } })).toBe('{"a":{"c":[3,1],"d":2},"b":1}');
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson(undefined)).toBe('{}');
    expect(hashRequestBody({ a: 1, b: { c: 2, d: 3 } })).toBe(
      hashRequestBody({ b: { d: 3, c: 2 }, a: 1 }),
    );
    expect(hashRequestBody({ list: [1, 2] })).not.toBe(hashRequestBody({ list: [2, 1] }));
  });

  it('builds a route scope without the query string', () => {
    const app = express();
    app.get('/api/v1/circles/:circleId/payments', (req, res) => {
      res.json({ route: idempotencyRoute(req) });
    });
    return request(app)
      .get('/api/v1/circles/c1/payments?cycleNumber=1')
      .expect(200)
      .expect({ route: 'GET /api/v1/circles/c1/payments' });
  });
});

describe('requireIdempotency middleware', () => {
  it('requires authentication and a valid Idempotency-Key header', async () => {
    const lock = new RecordingLock();

    const unauthenticated = await request(buildApp(lock, null))
      .post('/api/v1/circles/c1/payments')
      .set('Idempotency-Key', 'key-1')
      .send({});
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.code).toBe('UNAUTHENTICATED');
    expect(lock.acquires).toEqual([]);

    const missing = await request(buildApp(lock)).post('/api/v1/circles/c1/payments').send({});
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe('Idempotency-Key header is required');

    for (const invalid of ['has space', 'x'.repeat(201), 'tab\tkey', '']) {
      const response = await request(buildApp(lock))
        .post('/api/v1/circles/c1/payments')
        .set('Idempotency-Key', invalid)
        .send({});
      expect(response.status).toBe(400);
      expect(lock.acquires).toEqual([]);
    }
  });

  it('acquires a user + route + key scoped lock and releases it after the response', async () => {
    const lock = new RecordingLock();
    const response = await request(buildApp(lock))
      .post('/api/v1/circles/c1/payments?trace=1')
      .set('Idempotency-Key', 'key-1')
      .send({ amount: 100, payerTurnId: 't1' });

    expect(response.status).toBe(201);
    expect(lock.acquires).toEqual([
      {
        key: 'idem:lock:user-1:POST /api/v1/circles/c1/payments:key-1',
        ttlMs: 12_345,
      },
    ]);
    expect(lock.releases).toEqual([
      {
        key: 'idem:lock:user-1:POST /api/v1/circles/c1/payments:key-1',
        token: 'token-1',
      },
    ]);
    expect(response.body.idempotency).toEqual({
      userId: 'user-1',
      route: 'POST /api/v1/circles/c1/payments',
      key: 'key-1',
      requestHash: hashRequestBody({ amount: 100, payerTurnId: 't1' }),
    });
    expect(response.body.idempotency.requestHash).not.toContain('payerTurnId');
  });

  it('releases the lock after downstream failures as well', async () => {
    const lock = new RecordingLock();
    const response = await request(buildApp(lock))
      .post('/api/v1/circles/c1/payments')
      .set('Idempotency-Key', 'key-1')
      .send({ outcome: 'fail' });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      correlationId: expect.any(String),
    });
    expect(lock.releases).toEqual([
      { key: 'idem:lock:user-1:POST /api/v1/circles/c1/payments:key-1', token: 'token-1' },
    ]);
  });

  it('returns 409 when another request holds the lock', async () => {
    const lock = new RecordingLock();
    lock.acquireResult = null;

    const response = await request(buildApp(lock))
      .post('/api/v1/circles/c1/payments')
      .set('Idempotency-Key', 'key-1')
      .send({});

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'CONFLICT',
      message: 'A request with this Idempotency-Key is already in progress',
    });
    expect(lock.releases).toEqual([]);
  });

  it('returns 503 and logs the correlation id when the lock store fails', async () => {
    const lock = new RecordingLock();
    lock.acquireError = new ServiceUnavailableError('Idempotency lock store is unavailable');
    const app = buildApp(lock);

    const response = await request(app)
      .post('/api/v1/circles/c1/payments')
      .set('Idempotency-Key', 'key-1')
      .set('X-Correlation-ID', '550e8400-e29b-41d4-a716-446655440000')
      .send({});

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Idempotency lock store is unavailable',
      correlationId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(lock.releases).toEqual([]);
  });
});
