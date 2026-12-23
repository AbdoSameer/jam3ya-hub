import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadEnv } from '../../../src/config/env';
import { circleChannel } from '../../../src/infrastructure/events/channels';
import {
  CircleModel,
  MembershipModel,
  OutboxEventModel,
  TurnModel,
} from '../../../src/infrastructure/db/models';
import { MongoOutboxRepository } from '../../../src/infrastructure/db/repositories/MongoOutboxRepository';
import {
  JOB_NAMES,
  QUEUE_NAMES,
  reminderSchedulerId,
} from '../../../src/infrastructure/queue/jobNames';
import { deadLetterJobId } from '../../../src/infrastructure/queue/deadLetter';
import { buildJobOptions } from '../../../src/infrastructure/queue/queueOptions';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import { queueConnection } from '../../../src/infrastructure/redis/connectionOptions';
import {
  closeRedisClient,
  createRedisSubscriber,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import { createWorkerContainer } from '../../../src/workerContainer';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

describe('worker process container', () => {
  let mongo: MongoTestDb;
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let queues: QueueSet;
  let subscriber: RedisClient;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    redisServer = await setupRedisTestServer();
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    queues = createQueues({
      connection: queueConnection(redisServer.url),
      logger: createTestLogger().logger,
    });
  });

  afterAll(async () => {
    await closeQueues(queues);
    await rawRedis.quit();
    await redisServer.stop();
    await mongo.stop();
  });

  it('wires the relay, event worker, reminder scheduler, reminder worker and DLQ sweep', async () => {
    await rawRedis.flushdb();
    const captured = createTestLogger();
    const now = new Date('2026-12-23T09:00:00.000Z');
    const circleId = new Types.ObjectId();
    const userId = new Types.ObjectId();
    const membershipId = new Types.ObjectId();
    const turnId = new Types.ObjectId();

    await CircleModel.create({
      _id: circleId,
      name: 'Worker circle',
      contributionAmount: 15_000,
      frequency: 'monthly',
      startDate: new Date('2026-12-23T10:00:00.000Z'),
      status: 'active',
      currentCycle: 1,
      reminderSettings: { enabled: true, daysBeforeDue: 3 },
      createdAt: now,
      updatedAt: now,
    });
    await MembershipModel.create({
      _id: membershipId,
      circleId,
      userId,
      role: 'member',
      createdAt: now,
    });
    await TurnModel.create({
      _id: turnId,
      circleId,
      membershipId,
      turnOrder: 1,
      createdAt: now,
    });

    const outbox = new MongoOutboxRepository();
    const paymentId = new Types.ObjectId().toHexString();
    await outbox.append({
      type: 'payment.recorded',
      payload: {
        circleId: circleId.toHexString(),
        payment: { id: paymentId, status: 'confirmed' },
      },
    });
    const storedEvent = await OutboxEventModel.findOne({ type: 'payment.recorded' }).lean().exec();
    if (!storedEvent) {
      throw new Error('Expected a stored outbox event');
    }

    subscriber = createRedisSubscriber(redisServer.url, captured.logger);
    const publishedMessages: string[] = [];
    subscriber.on('message', (_channel, message) => publishedMessages.push(message));
    await subscriber.subscribe(circleChannel(circleId.toHexString()));

    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: mongo.uri,
      REDIS_URL: redisServer.url,
      JWT_ACCESS_SECRET: 'test-only-jwt-secret-with-more-than-32-chars',
      CORS_ORIGIN: 'http://allowed.test',
    });
    const container = createWorkerContainer(env, { logger: captured.logger });
    await container.mongoConnection.connect();
    container.start();

    try {
      // Relay publishes the stored outbox event to Redis Pub/Sub and enqueues a job.
      await waitFor(() => publishedMessages.length >= 1, {
        description: 'relay publishes pending outbox event to Redis Pub/Sub',
        intervalMs: 20,
      });
      const envelope = JSON.parse(publishedMessages[0] as string) as {
        eventId: string;
        type: string;
        payload: unknown;
        correlationId: string;
      };
      expect(envelope).toEqual({
        eventId: storedEvent.eventId,
        type: 'payment.recorded',
        payload: storedEvent.payload,
        correlationId: 'system',
      });
      const storedAfterRelay = await OutboxEventModel.findOne({ eventId: storedEvent.eventId })
        .lean()
        .exec();
      expect(storedAfterRelay?.publishedAt).toBeInstanceOf(Date);

      // The event worker consumes the deterministic job and logs delivery.
      const eventLog = await waitFor(
        () =>
          captured
            .entries()
            .find(
              (entry) =>
                entry.message === 'Domain event delivered' && entry.eventId === storedEvent.eventId,
            ) ?? null,
        { description: 'event worker delivers queued event job', intervalMs: 20 },
      );
      expect(eventLog).toMatchObject({
        level: 'info',
        type: 'payment.recorded',
        correlationId: 'system',
      });
      const eventJob = await queues.events.getJob(`event-${storedEvent.eventId}`);
      expect(eventJob?.name).toBe(JOB_NAMES.deliverDomainEvent);
      expect(await eventJob?.getState()).toBe('completed');

      // Scheduler sync creates one BullMQ job scheduler for the active circle.
      const scheduler = await waitFor(
        async () =>
          (await queues.reminders.getJobSchedulers(0, -1, true)).find(
            (entry) => entry.key === reminderSchedulerId(circleId.toHexString()),
          ) ?? null,
        { description: 'reminder scheduler sync', intervalMs: 20 },
      );
      expect(scheduler).toMatchObject({
        key: 'reminder-scheduler-' + circleId.toHexString(),
        name: JOB_NAMES.planCycleReminders,
        pattern: '0 9 * * *',
        tz: 'Africa/Cairo',
        template: {
          data: { circleId: circleId.toHexString(), correlationId: 'system' },
          opts: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
            removeOnFail: false,
          },
        },
      });
      expect(
        captured
          .entries()
          .some(
            (entry) =>
              entry.message === 'Reminder schedulers synced' &&
              entry.upserted === 1 &&
              entry.removed === 0,
          ),
      ).toBe(true);

      // The reminder worker runs the send use case and logs via NotificationPort.
      await queues.reminders.add(
        JOB_NAMES.sendPaymentReminder,
        {
          circleId: circleId.toHexString(),
          cycleNumber: 1,
          turnId: turnId.toHexString(),
          dateKey: '2026-12-20',
          correlationId: 'corr-worker-reminder',
        },
        buildJobOptions({ jobId: 'worker-reminder-1', backoffDelayMs: 50 }),
      );
      const reminderLog = await waitFor(
        () =>
          captured
            .entries()
            .find(
              (entry) =>
                entry.message === 'Payment reminder sent' &&
                entry.circleId === circleId.toHexString(),
            ) ?? null,
        { description: 'reminder worker sends notification', intervalMs: 20 },
      );
      expect(reminderLog).toMatchObject({
        level: 'info',
        circleName: 'Worker circle',
        cycleNumber: 1,
        dueDate: '2026-12-23T10:00:00.000Z',
        turnId: turnId.toHexString(),
        membershipId: membershipId.toHexString(),
        userId: userId.toHexString(),
        correlationId: 'corr-worker-reminder',
      });

      // A non-retryable unknown reminder job is copied to the DLQ and removed.
      await (queues.reminders as unknown as Queue).add(
        'unrecognized-job',
        { circleId: circleId.toHexString(), correlationId: 'corr-unknown' },
        buildJobOptions({ jobId: 'worker-unknown-1', backoffDelayMs: 50 }),
      );
      const dlqId = deadLetterJobId(QUEUE_NAMES.reminders, 'worker-unknown-1');
      const dlqJob = await waitFor(async () => (await queues.deadLetters.getJob(dlqId)) ?? null, {
        description: 'unknown reminder job copied to dead letter queue',
        intervalMs: 20,
      });
      expect(dlqJob.name).toBe('unrecognized-job');
      expect(dlqJob.data).toMatchObject({
        originalQueue: QUEUE_NAMES.reminders,
        originalJobId: 'worker-unknown-1',
        originalName: 'unrecognized-job',
        attemptsMade: 1,
        failedReason: 'Unknown reminder job: unrecognized-job',
        replayedAt: null,
      });
      await waitFor(async () => (await queues.reminders.getJob('worker-unknown-1')) === undefined, {
        description: 'failed source job removed after DLQ copy',
        intervalMs: 20,
      });
      expect(
        captured
          .entries()
          .some(
            (entry) =>
              entry.message === 'Job moved to dead letter queue' &&
              entry.dlqJobId === dlqId &&
              entry.originalJobId === 'worker-unknown-1',
          ),
      ).toBe(true);
    } finally {
      await container.close();
      await closeRedisClient(subscriber);
    }

    await container.close();
    expect(container.mongoConnection.isConnected()).toBe(false);
  });
});
