import Redis from 'ioredis';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RedisIdempotencyLock } from '../../../src/infrastructure/redis/idempotencyLock';
import {
  createRedisClient,
  closeRedisClient,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import { createLogger } from '../../../src/infrastructure/observability/logger';
import {
  IdempotencyRecordModel,
  OutboxEventModel,
  PaymentModel,
} from '../../../src/infrastructure/db/models';
import { createHttpTestApi, type HttpTestApi } from '../../helpers/httpApi';
import {
  HTTP_CONTRIBUTION_PIASTERS,
  createHttpCircleScenario,
  type HttpCircleScenario,
} from '../../helpers/httpCircleScenario';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { waitFor } from '../../helpers/waitFor';

const CORRELATION_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('HTTP idempotency', () => {
  let mongo: MongoTestDb;
  let redisServer: RedisTestServer;
  let redis: RedisClient;
  let rawRedis: Redis;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    redisServer = await setupRedisTestServer();
    redis = createRedisClient(redisServer.url, createLogger({ silent: true }));
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
  });

  beforeEach(async () => {
    await mongo.clear();
    await rawRedis.flushdb();
  });

  afterAll(async () => {
    await rawRedis.quit();
    await closeRedisClient(redis);
    await redisServer.stop();
    await mongo.stop();
  });

  function buildApi(logger = createLogger({ silent: true })): HttpTestApi {
    return createHttpTestApi({
      logger,
      idempotencyLock: new RedisIdempotencyLock(redis, logger),
    });
  }

  function paymentRequest(
    api: HttpTestApi,
    scenario: HttpCircleScenario,
    key: string,
    body: unknown,
  ): request.Test {
    return request(api.app)
      .post(`/api/v1/circles/${scenario.circleId}/payments`)
      .set('Authorization', `Bearer ${scenario.organizer.accessToken}`)
      .set('Idempotency-Key', key)
      .send(body as object);
  }

  it('replays the stored response without creating a second payment or outbox event', async () => {
    const api = buildApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'idem-replay' });
    const paymentsBefore = await PaymentModel.countDocuments();
    const outboxBefore = await OutboxEventModel.countDocuments();
    expect(paymentsBefore).toBe(0);
    const body = {
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    };

    const first = await paymentRequest(api, scenario, 'pay-key-1', body);
    expect(first.status).toBe(201);
    expect(first.body.payment).toMatchObject({
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
      status: 'confirmed',
    });

    // Same payload with reordered JSON keys hashes identically.
    const reordered = {
      amount: body.amount,
      cycleNumber: body.cycleNumber,
      payerTurnId: body.payerTurnId,
    };
    const replay = await paymentRequest(api, scenario, 'pay-key-1', reordered);
    expect(replay.status).toBe(first.status);
    expect(replay.body).toEqual(first.body);

    expect(await PaymentModel.countDocuments()).toBe(paymentsBefore + 1);
    expect(await OutboxEventModel.countDocuments()).toBe(outboxBefore + 1);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);

    const lockKey = `idem:lock:${scenario.organizer.userId}:POST /api/v1/circles/${scenario.circleId}/payments:pay-key-1`;
    const token = await api.idempotencyLock.acquire(lockKey, 5_000);
    expect(token).not.toBeNull();
    if (token) {
      await api.idempotencyLock.release(lockKey, token);
    }
  });

  it('rejects reusing a key with a different body and creates nothing', async () => {
    const api = buildApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'idem-mismatch' });
    const outboxBefore = await OutboxEventModel.countDocuments();

    const first = await paymentRequest(api, scenario, 'shared-key', {
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    });
    expect(first.status).toBe(201);

    const mismatch = await paymentRequest(api, scenario, 'shared-key', {
      payerTurnId: scenario.turnIds[1],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body).toMatchObject({
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Idempotency-Key was reused with a different request',
      correlationId: expect.any(String),
    });

    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await OutboxEventModel.countDocuments()).toBe(outboxBefore + 1);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);
  });

  it('returns 409 while another request holds the key lock and runs once released', async () => {
    const api = buildApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'idem-inflight' });
    const lockKey = `idem:lock:${scenario.organizer.userId}:POST /api/v1/circles/${scenario.circleId}/payments:inflight-key`;
    const heldToken = await api.idempotencyLock.acquire(lockKey, 30_000);
    expect(heldToken).not.toBeNull();

    const body = {
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    };
    const conflict = await paymentRequest(api, scenario, 'inflight-key', body);
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      code: 'CONFLICT',
      message: 'A request with this Idempotency-Key is already in progress',
      correlationId: expect.any(String),
    });
    expect(await PaymentModel.countDocuments()).toBe(0);

    if (heldToken) {
      await api.idempotencyLock.release(lockKey, heldToken);
    }
    const retried = await paymentRequest(api, scenario, 'inflight-key', body);
    expect(retried.status).toBe(201);
    expect(await PaymentModel.countDocuments()).toBe(1);
  });

  it('releases the lock after a failed request so the same key can be retried', async () => {
    const api = buildApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'idem-retry' });
    const missingTurnId = new Types.ObjectId().toHexString();

    const failed = await paymentRequest(api, scenario, 'retry-key', {
      payerTurnId: missingTurnId,
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    });
    expect(failed.status).toBe(404);
    expect(await PaymentModel.countDocuments()).toBe(0);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(0);

    const body = {
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS,
    };
    const retried = await paymentRequest(api, scenario, 'retry-key', body);
    expect(retried.status).toBe(201);
    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);

    const replay = await paymentRequest(api, scenario, 'retry-key', body);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(retried.body);
  });

  it('returns 503 with the request correlation id when the lock store is unavailable', async () => {
    const logger = createLogger({ silent: true });
    const failingRedis = {
      set: async () => {
        throw new Error('redis connection refused');
      },
    } as unknown as RedisClient;
    const api = createHttpTestApi({
      logger,
      idempotencyLock: new RedisIdempotencyLock(failingRedis, logger),
    });
    const signUp = await api.signUp({ email: 'lock-down@example.com' });

    const response = await request(api.app)
      .post('/api/v1/circles/aaaaaaaaaaaaaaaaaaaaaaaa/payments')
      .set('Authorization', `Bearer ${signUp.accessToken}`)
      .set('Idempotency-Key', 'lock-down-key')
      .set('X-Correlation-ID', CORRELATION_ID)
      .send({
        payerTurnId: new Types.ObjectId().toHexString(),
        cycleNumber: 1,
        amount: HTTP_CONTRIBUTION_PIASTERS,
      });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Idempotency lock store is unavailable',
      correlationId: CORRELATION_ID,
    });
    expect(await IdempotencyRecordModel.countDocuments()).toBe(0);
  });

  describe('RedisIdempotencyLock', () => {
    it('acquires once, releases with compare-and-delete and expires after its TTL', async () => {
      const lock = new RedisIdempotencyLock(redis, createLogger({ silent: true }));

      const first = await lock.acquire('lock:test', 30_000);
      expect(first).toEqual(expect.any(String));
      expect(await lock.acquire('lock:test', 30_000)).toBeNull();

      await lock.release('lock:test', 'someone-elses-token');
      expect(await lock.acquire('lock:test', 30_000)).toBeNull();

      if (first) {
        await lock.release('lock:test', first);
      }
      const second = await lock.acquire('lock:test', 30_000);
      expect(second).not.toBeNull();
      if (second) {
        await lock.release('lock:test', second);
      }

      const expiring = await lock.acquire('lock:expiring', 60);
      expect(expiring).not.toBeNull();
      await waitFor(async () => (await rawRedis.exists('lock:expiring')) === 0, {
        description: 'idempotency lock TTL expiry',
      });
      const reacquired = await lock.acquire('lock:expiring', 30_000);
      expect(reacquired).not.toBeNull();
      if (reacquired) {
        await lock.release('lock:expiring', reacquired);
      }
    });
  });
});
