import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../../src/app';
import { Hs256TokenService } from '../../../src/infrastructure/auth/jwt';
import {
  DeadLetterService,
  deadLetterJobId,
  replayJobId,
  type DeadLetterJobData,
} from '../../../src/infrastructure/queue/deadLetter';
import { JOB_NAMES, QUEUE_NAMES } from '../../../src/infrastructure/queue/jobNames';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import { queueConnection } from '../../../src/infrastructure/redis/connectionOptions';
import { FixedClock } from '../../helpers/inMemoryRepositories';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger, type CapturingLogger } from '../../helpers/testLogger';
import { TEST_JWT_SECRET } from '../../helpers/httpApi';

describe('admin dead letter routes', () => {
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let queues: QueueSet;
  let captured: CapturingLogger;
  let tokens: Hs256TokenService;
  let app: ReturnType<typeof createApp>;
  let service: DeadLetterService;
  let clock: FixedClock;

  const adminToken = () => tokens.signAccessToken({ subject: 'admin-1', role: 'admin' });
  const userToken = () => tokens.signAccessToken({ subject: 'user-1', role: 'user' });

  beforeAll(async () => {
    redisServer = await setupRedisTestServer();
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    queues = createQueues({
      connection: queueConnection(redisServer.url),
      logger: createTestLogger().logger,
    });
    tokens = new Hs256TokenService(TEST_JWT_SECRET);
  });

  beforeEach(async () => {
    await rawRedis.flushdb();
    captured = createTestLogger();
    clock = new FixedClock();
    service = new DeadLetterService({
      dlqQueue: queues.deadLetters,
      sourceQueues: {
        [QUEUE_NAMES.events]: queues.events,
        [QUEUE_NAMES.reminders]: queues.reminders,
      },
      clock,
      logger: captured.logger,
    });
    app = createApp({
      logger: captured.logger,
      isDatabaseConnected: () => true,
      adminDependencies: { tokens, deadLetters: service },
    });
  });

  afterAll(async () => {
    await closeQueues(queues);
    await rawRedis.quit();
    await redisServer.stop();
  });

  async function seedDeadLetter(): Promise<{ dlqId: string; data: DeadLetterJobData }> {
    const dlqId = deadLetterJobId(QUEUE_NAMES.events, 'route-src-1');
    const data: DeadLetterJobData = {
      originalQueue: QUEUE_NAMES.events,
      originalJobId: 'route-src-1',
      originalName: JOB_NAMES.deliverDomainEvent,
      data: {
        eventId: 'event-1',
        type: 'payment.recorded',
        payload: { circleId: 'circle-1' },
        correlationId: 'correlation-1',
      },
      attemptsMade: 5,
      failedReason: 'forced failure',
      failedAt: '2026-01-01T09:00:00.000Z',
      replayedAt: null,
    };
    await queues.deadLetters.add(JOB_NAMES.deliverDomainEvent, data, {
      jobId: dlqId,
      removeOnComplete: false,
      removeOnFail: false,
    });
    return { dlqId, data };
  }

  it('requires authentication and a platform admin role to list and replay dead letters', async () => {
    const { dlqId } = await seedDeadLetter();
    const replayUrl = `/api/v1/admin/dead-letters/${dlqId}/replay`;
    const replayId = replayJobId(dlqId);

    const anonymousList = await request(app).get('/api/v1/admin/dead-letters');
    expect(anonymousList.status).toBe(401);
    expect(anonymousList.body.code).toBe('UNAUTHENTICATED');

    const userList = await request(app)
      .get('/api/v1/admin/dead-letters')
      .set('Authorization', `Bearer ${userToken()}`);
    expect(userList.status).toBe(403);
    expect(userList.body).toMatchObject({ code: 'FORBIDDEN' });
    expect(userList.body.message).toContain('admin');

    const adminList = await request(app)
      .get('/api/v1/admin/dead-letters')
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body).toEqual({
      deadLetters: [
        {
          id: dlqId,
          name: JOB_NAMES.deliverDomainEvent,
          originalQueue: QUEUE_NAMES.events,
          originalJobId: 'route-src-1',
          data: {
            eventId: 'event-1',
            type: 'payment.recorded',
            payload: { circleId: 'circle-1' },
            correlationId: 'correlation-1',
          },
          attemptsMade: 5,
          failedReason: 'forced failure',
          failedAt: '2026-01-01T09:00:00.000Z',
          replayedAt: null,
        },
      ],
    });

    const anonymousReplay = await request(app).post(replayUrl);
    expect(anonymousReplay.status).toBe(401);

    const userReplay = await request(app)
      .post(replayUrl)
      .set('Authorization', `Bearer ${userToken()}`);
    expect(userReplay.status).toBe(403);
    expect(userReplay.body.code).toBe('FORBIDDEN');
    expect(await queues.events.getJob(replayId)).toBeUndefined();

    const adminReplay = await request(app)
      .post(replayUrl)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(adminReplay.status).toBe(200);
    expect(adminReplay.body).toEqual({
      replayed: true,
      alreadyReplayed: false,
      dlqJobId: dlqId,
      replayJobId: replayId,
    });

    const replayJob = await queues.events.getJob(replayId);
    expect(replayJob?.name).toBe(JOB_NAMES.deliverDomainEvent);
    expect(replayJob?.data).toEqual({
      eventId: 'event-1',
      type: 'payment.recorded',
      payload: { circleId: 'circle-1' },
      correlationId: 'correlation-1',
    });

    const repeated = await request(app)
      .post(replayUrl)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual({
      replayed: false,
      alreadyReplayed: true,
      dlqJobId: dlqId,
      replayJobId: replayId,
    });
    expect(
      await queues.events.getJobs(['waiting', 'delayed', 'prioritized', 'active', 'completed']),
    ).toHaveLength(1);

    const audit = captured
      .entries()
      .filter(
        (entry) =>
          entry.message === 'Dead letter replayed' ||
          entry.message === 'Dead letter replay skipped',
      );
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({
      message: 'Dead letter replayed',
      actorId: 'admin-1',
      dlqJobId: dlqId,
      originalQueue: QUEUE_NAMES.events,
      originalJobId: 'route-src-1',
      replayJobId: replayId,
      alreadyReplayed: false,
    });
    expect(audit[1]).toMatchObject({
      message: 'Dead letter replay skipped',
      actorId: 'admin-1',
      dlqJobId: dlqId,
      alreadyReplayed: true,
    });
  });

  it('rejects unknown or malformed dead letter ids', async () => {
    const unknown = await request(app)
      .post('/api/v1/admin/dead-letters/does-not-exist/replay')
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Dead letter job not found',
      correlationId: expect.any(String),
    });

    const tooLong = await request(app)
      .post(`/api/v1/admin/dead-letters/${'a'.repeat(301)}/replay`)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(tooLong.status).toBe(400);
    expect(tooLong.body).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'A valid dead letter job id is required',
    });
  });
});
