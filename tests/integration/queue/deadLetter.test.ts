import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { EventJobData } from '../../../src/infrastructure/events/outboxRelay';
import {
  DeadLetterService,
  deadLetterJobId,
  replayJobId,
  type DeadLetterJobData,
} from '../../../src/infrastructure/queue/deadLetter';
import { JOB_NAMES, QUEUE_NAMES } from '../../../src/infrastructure/queue/jobNames';
import { buildJobOptions } from '../../../src/infrastructure/queue/queueOptions';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import { workerConnection } from '../../../src/infrastructure/redis/connectionOptions';
import { expectAppError } from '../../helpers/assertions';
import { FixedClock } from '../../helpers/inMemoryRepositories';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger, type CapturingLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

const EVENT_DATA: EventJobData = {
  eventId: 'event-replay-1',
  type: 'payment.recorded',
  payload: { circleId: 'circle-1', payment: { id: 'payment-1' } },
  correlationId: 'correlation-1',
};

function failingWorker(queueName: string, message: string) {
  const worker = new Worker(
    queueName,
    async () => {
      throw new Error(message);
    },
    { connection: workerConnection(redisUrl!), autorun: false },
  );
  worker.on('error', () => undefined);
  return worker;
}

let redisUrl: string;

describe('DeadLetterService with real BullMQ', () => {
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let queues: QueueSet;
  let captured: CapturingLogger;
  let clock: FixedClock;
  let service: DeadLetterService;

  beforeAll(async () => {
    redisServer = await setupRedisTestServer();
    redisUrl = redisServer.url;
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    captured = createTestLogger();
    queues = createQueues({
      connection: workerConnection(redisServer.url),
      logger: captured.logger,
    });
  });

  beforeEach(async () => {
    await rawRedis.flushdb();
    captured = createTestLogger();
    // Recreate the service logger is not possible; use a fresh logger on the queues only if needed.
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
  });

  afterAll(async () => {
    await closeQueues(queues);
    await rawRedis.quit();
    await redisServer.stop();
  });

  it('copies only a final failure to the DLQ and removes the source job after the copy succeeds', async () => {
    const worker = failingWorker(QUEUE_NAMES.events, 'forced final failure');
    service.wireWorker(worker, QUEUE_NAMES.events);
    let runError: unknown;
    const run = worker.run().catch((error: unknown) => {
      runError = error;
    });
    const sourceJobId = 'job-final-1';
    const dlqId = deadLetterJobId(QUEUE_NAMES.events, sourceJobId);

    try {
      await queues.events.add(
        JOB_NAMES.deliverDomainEvent,
        EVENT_DATA,
        buildJobOptions({ jobId: sourceJobId, attempts: 2, backoffDelayMs: 200 }),
      );

      await waitFor(
        async () => {
          const job = await queues.events.getJob(sourceJobId);
          const state = await job?.getState();
          return state === 'delayed' ? state : null;
        },
        { description: 'first failed attempt waiting for retry', intervalMs: 10 },
      );
      expect(await queues.events.getJob(sourceJobId)).toBeDefined();
      expect(await queues.deadLetters.getJob(dlqId)).toBeUndefined();

      const dlqJob = await waitFor(async () => queues.deadLetters.getJob(dlqId), {
        description: 'dead letter copy after final failure',
        intervalMs: 20,
      });
      await waitFor(async () => (await queues.events.getJob(sourceJobId)) === undefined, {
        description: 'failed source job removed after copy',
        intervalMs: 10,
      });

      expect(dlqJob.id).toBe(dlqId);
      expect(dlqJob.name).toBe(JOB_NAMES.deliverDomainEvent);
      expect(dlqJob.data).toEqual({
        originalQueue: QUEUE_NAMES.events,
        originalJobId: sourceJobId,
        originalName: JOB_NAMES.deliverDomainEvent,
        data: EVENT_DATA,
        attemptsMade: 2,
        failedReason: 'forced final failure',
        failedAt: clock.now().toISOString(),
        replayedAt: null,
      });
      expect(await queues.deadLetters.getJobs(['waiting', 'delayed', 'prioritized'])).toHaveLength(
        1,
      );
      const audit = captured
        .entries()
        .filter((entry) => entry.message === 'Job moved to dead letter queue');
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        level: 'warn',
        sourceQueue: QUEUE_NAMES.events,
        originalJobId: sourceJobId,
        jobName: JOB_NAMES.deliverDomainEvent,
        dlqJobId: dlqId,
        attemptsMade: 2,
      });
    } finally {
      await worker.close();
      await run;
    }
    expect(runError).toBeUndefined();
  });

  it('sweeps missed final failures from both source queues and leaves nothing behind', async () => {
    const eventWorker = failingWorker(QUEUE_NAMES.events, 'event boom');
    const reminderWorker = failingWorker(QUEUE_NAMES.reminders, 'reminder boom');
    const eventRun = eventWorker.run();
    const reminderRun = reminderWorker.run();

    try {
      await queues.events.add(
        JOB_NAMES.deliverDomainEvent,
        EVENT_DATA,
        buildJobOptions({ jobId: 'missed-event-1', attempts: 1, backoffDelayMs: 20 }),
      );
      await queues.reminders.add(
        JOB_NAMES.planCycleReminders,
        { circleId: 'circle-1', correlationId: 'correlation-2' },
        buildJobOptions({ jobId: 'missed-reminder-1', attempts: 1, backoffDelayMs: 20 }),
      );

      await waitFor(
        async () => (await (await queues.events.getJob('missed-event-1'))?.getState()) === 'failed',
        { description: 'event job failed without DLQ copy', intervalMs: 10 },
      );
      await waitFor(
        async () =>
          (await (await queues.reminders.getJob('missed-reminder-1'))?.getState()) === 'failed',
        { description: 'reminder job failed without DLQ copy', intervalMs: 10 },
      );
    } finally {
      await eventWorker.close();
      await reminderWorker.close();
      await Promise.all([eventRun, reminderRun]);
    }

    expect(await queues.deadLetters.getJobCounts('waiting')).toMatchObject({ waiting: 0 });

    expect(await service.sweepFailedJobs()).toBe(2);

    const dlqIds = [
      deadLetterJobId(QUEUE_NAMES.events, 'missed-event-1'),
      deadLetterJobId(QUEUE_NAMES.reminders, 'missed-reminder-1'),
    ];
    await waitFor(async () => (await queues.events.getJob('missed-event-1')) === undefined, {
      description: 'swept event job removed',
    });
    await waitFor(async () => (await queues.reminders.getJob('missed-reminder-1')) === undefined, {
      description: 'swept reminder job removed',
    });

    const entries = await service.list();
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.id).sort()).toEqual([...dlqIds].sort());
    expect(entries.find((entry) => entry.id === dlqIds[0])).toMatchObject({
      name: JOB_NAMES.deliverDomainEvent,
      originalQueue: QUEUE_NAMES.events,
      originalJobId: 'missed-event-1',
      data: EVENT_DATA,
      attemptsMade: 1,
      failedReason: 'event boom',
      failedAt: clock.now().toISOString(),
      replayedAt: null,
    });
    expect(entries.find((entry) => entry.id === dlqIds[1])).toMatchObject({
      name: JOB_NAMES.planCycleReminders,
      originalQueue: QUEUE_NAMES.reminders,
      originalJobId: 'missed-reminder-1',
      data: { circleId: 'circle-1', correlationId: 'correlation-2' },
      failedReason: 'reminder boom',
    });
    expect(await service.sweepFailedJobs()).toBe(0);
    expect(await service.list()).toHaveLength(2);
  });

  it('replays once with an admin audit log and treats repeated replay as a safe no-op', async () => {
    const sourceJobId = 'src-replay-1';
    const dlqId = deadLetterJobId(QUEUE_NAMES.events, sourceJobId);
    const original: DeadLetterJobData = {
      originalQueue: QUEUE_NAMES.events,
      originalJobId: sourceJobId,
      originalName: JOB_NAMES.deliverDomainEvent,
      data: EVENT_DATA,
      attemptsMade: 5,
      failedReason: 'forced failure',
      failedAt: '2026-01-01T09:00:00.000Z',
      replayedAt: null,
    };
    await queues.deadLetters.add(JOB_NAMES.deliverDomainEvent, original, {
      jobId: dlqId,
      removeOnComplete: false,
      removeOnFail: false,
    });

    const first = await service.replay(dlqId, 'admin-1');
    const replayId = replayJobId(dlqId);
    expect(first).toEqual({
      replayed: true,
      alreadyReplayed: false,
      dlqJobId: dlqId,
      replayJobId: replayId,
    });

    const replayJob = await queues.events.getJob(replayId);
    if (!replayJob) {
      throw new Error('Expected the replay job to be enqueued');
    }
    expect(replayJob.name).toBe(JOB_NAMES.deliverDomainEvent);
    expect(replayJob.data).toEqual(EVENT_DATA);
    expect(replayJob.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
    });
    expect(replayId).not.toContain(':');

    const replayed = await service.list();
    expect(replayed[0]).toMatchObject({
      id: dlqId,
      replayedAt: clock.now().toISOString(),
    });
    expect(await service.replay(dlqId, 'admin-2')).toEqual({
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
      level: 'info',
      message: 'Dead letter replayed',
      actorId: 'admin-1',
      dlqJobId: dlqId,
      originalQueue: QUEUE_NAMES.events,
      originalJobId: sourceJobId,
      replayJobId: replayId,
      alreadyReplayed: false,
    });
    expect(audit[1]).toMatchObject({
      level: 'info',
      message: 'Dead letter replay skipped',
      actorId: 'admin-2',
      dlqJobId: dlqId,
      replayJobId: replayId,
      alreadyReplayed: true,
    });

    await expectAppError(service.replay('missing-dlq-job', 'admin-1'), {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Dead letter job not found',
    });
  });
});
