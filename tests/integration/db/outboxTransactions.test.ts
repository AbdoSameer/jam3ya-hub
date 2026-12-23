import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runWrite } from '../../../src/application/use-cases/shared/idempotency';
import { RecordPaymentUseCase } from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import type { Payment } from '../../../src/domain/entities/Payment';
import { Money } from '../../../src/domain/value-objects/Money';
import { circleChannel } from '../../../src/infrastructure/events/channels';
import { OutboxRelay, type EventJobData } from '../../../src/infrastructure/events/outboxRelay';
import { RedisEventBus } from '../../../src/infrastructure/events/redisEventBus';
import {
  IdempotencyRecordModel,
  OutboxEventModel,
  PaymentModel,
} from '../../../src/infrastructure/db/models';
import { createEventWorker } from '../../../src/infrastructure/queue/eventWorker';
import { JOB_NAMES } from '../../../src/infrastructure/queue/jobNames';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import {
  closeRedisClient,
  createRedisClient,
  createRedisSubscriber,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import {
  queueConnection,
  workerConnection,
} from '../../../src/infrastructure/redis/connectionOptions';
import { expectAppError } from '../../helpers/assertions';
import {
  MONGO_CONTRIBUTION_PIASTERS,
  createMongoCircleScenario,
  type MongoCircleScenario,
} from '../../helpers/mongoScenario';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

describe('Mongo transactions, outbox relay and event worker', () => {
  let mongo: MongoTestDb;
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let publisher: RedisClient;
  let subscriber: RedisClient;
  let queues: QueueSet;
  const captured = createTestLogger();

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    redisServer = await setupRedisTestServer();
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    publisher = createRedisClient(redisServer.url, captured.logger);
    subscriber = createRedisSubscriber(redisServer.url, captured.logger);
    queues = createQueues({
      connection: queueConnection(redisServer.url),
      logger: captured.logger,
    });
  });

  beforeEach(async () => {
    await mongo.clear();
    await rawRedis.flushdb();
  });

  afterAll(async () => {
    await closeQueues(queues);
    await Promise.all([closeRedisClient(publisher), closeRedisClient(subscriber)]);
    await rawRedis.quit();
    await redisServer.stop();
    await mongo.stop();
  });

  function idempotencyContext(scenario: MongoCircleScenario, key: string, hash = 'hash-1') {
    return {
      userId: scenario.organizerId,
      route: `POST /api/v1/circles/${scenario.circleId}/payments`,
      key,
      requestHash: hash,
    };
  }

  it('commits payment, outbox event and idempotency record in one transaction and replays safely', async () => {
    const scenario = await createMongoCircleScenario();
    const useCase = new RecordPaymentUseCase(scenario);
    const context = idempotencyContext(scenario, 'pay-key-1');

    const first = await useCase.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0] as string,
      cycleNumber: 1,
      amount: MONGO_CONTRIBUTION_PIASTERS,
      idempotency: context,
    });

    expect(first.payment).toMatchObject({
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: MONGO_CONTRIBUTION_PIASTERS,
      status: 'confirmed',
    });
    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await OutboxEventModel.countDocuments({ type: 'payment.recorded' })).toBe(1);
    expect(await OutboxEventModel.countDocuments()).toBe(2);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);
    const record = await IdempotencyRecordModel.findOne({ key: 'pay-key-1' }).lean().exec();
    expect(record?.requestHash).toBe('hash-1');
    expect(record?.response).toEqual({ statusCode: 201, body: { payment: first.payment } });
    expect(record?.expiresAt).toEqual(
      new Date(scenario.clock.now().getTime() + 24 * 60 * 60 * 1000),
    );

    const replay = await useCase.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0] as string,
      cycleNumber: 1,
      amount: MONGO_CONTRIBUTION_PIASTERS,
      idempotency: context,
    });
    expect(replay).toEqual(first);
    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await OutboxEventModel.countDocuments()).toBe(2);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);

    await expectAppError(
      useCase.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        payerTurnId: scenario.turnIds[1] as string,
        cycleNumber: 1,
        amount: MONGO_CONTRIBUTION_PIASTERS,
        idempotency: idempotencyContext(scenario, 'pay-key-1', 'different-hash'),
      }),
      { statusCode: 422, code: 'UNPROCESSABLE_ENTITY' },
    );
    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await OutboxEventModel.countDocuments()).toBe(2);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);
  });

  it('rolls back payment, outbox and idempotency writes together when a transaction fails', async () => {
    const scenario = await createMongoCircleScenario();
    const outboxBefore = await OutboxEventModel.countDocuments();
    const payment: Payment = {
      id: scenario.ids.next(),
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0] as string,
      cycleNumber: 1,
      amount: Money.fromPiasters(MONGO_CONTRIBUTION_PIASTERS),
      status: 'confirmed',
      recordedBy: scenario.organizerId,
      recordedAt: scenario.clock.now(),
      voidedBy: null,
      voidedAt: null,
      voidReason: null,
    };

    await expect(
      runWrite(scenario, idempotencyContext(scenario, 'failed-key'), async () => {
        await scenario.payments.save(payment);
        await scenario.outbox.append({
          type: 'payment.recorded',
          payload: { circleId: scenario.circleId },
        });
        await scenario.idempotency.save({
          userId: scenario.organizerId,
          route: 'POST /api/v1/circles/c/payments',
          key: 'inner-key',
          requestHash: 'hash-inner',
          response: { statusCode: 201, body: { ok: true } },
          expiresAt: new Date(scenario.clock.now().getTime() + 60_000),
        });
        throw new Error('Business write failed');
      }),
    ).rejects.toThrow('Business write failed');

    expect(await PaymentModel.countDocuments()).toBe(0);
    expect(await OutboxEventModel.countDocuments()).toBe(outboxBefore);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(0);
  });

  it('relays outbox events with deterministic jobs and live Redis Pub/Sub, then an event worker delivers them', async () => {
    const scenario = await createMongoCircleScenario();
    const eventBus = new RedisEventBus(subscriber, captured.logger);
    const relay = new OutboxRelay({
      outbox: scenario.outbox,
      eventsQueue: queues.events,
      publisher,
      clock: scenario.clock,
      logger: captured.logger,
    });

    const received: string[] = [];
    const subscription = await eventBus.subscribe(circleChannel(scenario.circleId), (message) => {
      received.push(message);
    });

    let worker: ReturnType<typeof createEventWorker> | null = null;
    try {
      const activation = await OutboxEventModel.findOne({ type: 'circle.activated' }).lean().exec();
      if (!activation) {
        throw new Error('Expected the activation outbox event');
      }
      expect(activation.publishedAt).toBeNull();
      expect(activation.claimedAt).toBeNull();

      expect(await relay.tick()).toBe(1);
      expect(await relay.tick()).toBe(0);

      const activationEnvelope = {
        eventId: activation.eventId,
        type: 'circle.activated',
        payload: { circleId: scenario.circleId, currentCycle: 1 },
        correlationId: 'system',
      };
      expect(received.map((message) => JSON.parse(message) as unknown)).toEqual([
        activationEnvelope,
      ]);

      const activationJobId = `event-${activation.eventId}`;
      const activationJob = await queues.events.getJob(activationJobId);
      if (!activationJob) {
        throw new Error('Expected deterministic event job');
      }
      expect(activationJob.id).toBe(activationJobId);
      expect(activationJob.name).toBe(JOB_NAMES.deliverDomainEvent);
      expect(activationJob.data).toEqual({
        eventId: activation.eventId,
        type: 'circle.activated',
        payload: { circleId: scenario.circleId, currentCycle: 1 },
        correlationId: 'system',
      });
      expect(activationJob.opts).toMatchObject({
        attempts: 5,
        backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
      });
      expect(activationJob.opts.removeOnComplete).toEqual({ count: 1000 });
      expect(activationJob.opts.removeOnFail).toBe(false);
      expect(activationJobId).not.toContain(':');

      const stored = await OutboxEventModel.findOne({ eventId: activation.eventId }).lean().exec();
      expect(stored?.claimedAt).toEqual(scenario.clock.now());
      expect(stored?.publishedAt).toEqual(scenario.clock.now());

      expect(await queueJobs(queues.events)).toBe(1);

      await new RecordPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        payerTurnId: scenario.turnIds[0] as string,
        cycleNumber: 1,
        amount: MONGO_CONTRIBUTION_PIASTERS,
        idempotency: idempotencyContext(scenario, 'pay-key-relay'),
      });

      expect(await relay.tick()).toBe(1);
      expect(received).toHaveLength(2);
      const paymentEnvelope = JSON.parse(received[1] as string) as {
        eventId: string;
        type: string;
        payload: { circleId: string; payment: { id: string } };
        correlationId: string;
      };
      expect(paymentEnvelope).toMatchObject({
        type: 'payment.recorded',
        payload: { circleId: scenario.circleId },
        correlationId: 'system',
      });
      const paymentEvent = await OutboxEventModel.findOne({ eventId: paymentEnvelope.eventId })
        .lean()
        .exec();
      expect(paymentEvent?.publishedAt).toEqual(scenario.clock.now());
      const paymentJobId = `event-${paymentEnvelope.eventId}`;
      expect(await queues.events.getJob(paymentJobId)).toBeDefined();
      expect(await queueJobs(queues.events)).toBe(2);

      worker = createEventWorker({
        connection: workerConnection(redisServer.url),
        logger: captured.logger,
        autorun: false,
      });
      let runError: unknown;
      void worker.run().catch((error: unknown) => {
        runError = error;
      });
      await waitFor(
        async () =>
          (await queues.events.getJob(activationJobId).then((job) => job?.getState())) ===
          'completed',
        { description: 'event job delivery' },
      );
      await waitFor(
        async () =>
          (await queues.events.getJob(paymentJobId).then((job) => job?.getState())) === 'completed',
        { description: 'payment event job delivery' },
      );
      const delivered = captured
        .entries()
        .filter((entry) => entry.message === 'Domain event delivered');
      expect(
        delivered.some(
          (entry) =>
            entry.eventId === activation.eventId &&
            entry.type === 'circle.activated' &&
            entry.correlationId === 'system',
        ),
      ).toBe(true);
      expect(
        delivered.some(
          (entry) =>
            entry.eventId === paymentEnvelope.eventId &&
            entry.type === 'payment.recorded' &&
            entry.correlationId === 'system',
        ),
      ).toBe(true);
      await worker.close();
      worker = null;
      expect(runError).toBeUndefined();
    } finally {
      if (worker) {
        await worker.close();
      }
      await subscription.close();
    }
  });
});

async function queueJobs(queue: Queue<EventJobData>): Promise<number> {
  return (await queue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed'])).length;
}
