import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Circle } from '../../../src/domain/entities/Circle';
import type { Membership } from '../../../src/domain/entities/Membership';
import type { Payment } from '../../../src/domain/entities/Payment';
import type { Turn } from '../../../src/domain/entities/Turn';
import { Money } from '../../../src/domain/value-objects/Money';
import { LogNotificationAdapter } from '../../../src/infrastructure/notifications/logNotifier';
import { BullReminderQueue } from '../../../src/infrastructure/queue/bullReminderQueue';
import {
  JOB_NAMES,
  reminderJobId,
  reminderSchedulerId,
} from '../../../src/infrastructure/queue/jobNames';
import { buildJobOptions } from '../../../src/infrastructure/queue/queueOptions';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import { ReminderScheduler } from '../../../src/infrastructure/queue/reminderScheduler';
import { createReminderWorker } from '../../../src/infrastructure/queue/reminderWorker';
import { workerConnection } from '../../../src/infrastructure/redis/connectionOptions';
import { PlanCycleRemindersUseCase } from '../../../src/application/use-cases/reminders/PlanCycleRemindersUseCase';
import { SendPaymentReminderUseCase } from '../../../src/application/use-cases/reminders/SendPaymentReminderUseCase';
import { runWithCorrelationId } from '../../../src/infrastructure/observability/requestContext';
import {
  FixedClock,
  InMemoryCircleRepository,
  createTestContext,
} from '../../helpers/inMemoryRepositories';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger, type CapturingLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const START_DATE = new Date('2026-03-10T16:00:00.000Z');
// 2026-03-07 in Cairo (reminder day for cycle 1 with 3 days before due).
const REMINDER_DAY_CAIRO = new Date('2026-03-06T22:30:00.000Z');

function makeCircle(overrides: Partial<Circle> = {}): Circle {
  return {
    id: 'circle-1',
    name: 'Family circle',
    contributionAmount: Money.fromPiasters(15000),
    frequency: 'monthly',
    startDate: START_DATE,
    status: 'active',
    currentCycle: 1,
    reminderSettings: { enabled: true, daysBeforeDue: 3 },
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function makeMembership(id: string, circleId: string, userId: string): Membership {
  return { id, circleId, userId, role: 'member', createdAt: CREATED_AT };
}

function makeTurn(id: string, circleId: string, membershipId: string, order: number): Turn {
  return { id, circleId, membershipId, turnOrder: order, createdAt: CREATED_AT };
}

function makePayment(circleId: string, payerTurnId: string): Payment {
  return {
    id: 'payment-1',
    circleId,
    payerTurnId,
    cycleNumber: 1,
    amount: Money.fromPiasters(15000),
    status: 'confirmed',
    recordedBy: 'organizer-1',
    recordedAt: CREATED_AT,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
  };
}

describe('reminder queue, scheduler and worker', () => {
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let queues: QueueSet;
  let captured: CapturingLogger;

  beforeAll(async () => {
    redisServer = await setupRedisTestServer();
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
  });

  afterAll(async () => {
    await closeQueues(queues);
    await rawRedis.quit();
    await redisServer.stop();
  });

  it('upserts one scheduler per active circle with reminders and removes stale schedulers', async () => {
    const circles = new InMemoryCircleRepository();
    await circles.save(makeCircle({ id: 'rem-1' }));
    await circles.save(makeCircle({ id: 'rem-2' }));
    await circles.save(
      makeCircle({ id: 'no-reminders', reminderSettings: { enabled: false, daysBeforeDue: 3 } }),
    );
    await circles.save(makeCircle({ id: 'completed', status: 'completed' }));
    await circles.save(makeCircle({ id: 'draft', status: 'draft' }));
    const scheduler = new ReminderScheduler({
      queue: queues.reminders,
      circles,
      logger: captured.logger,
    });

    expect(await scheduler.sync()).toEqual({ upserted: 2, removed: 0 });
    let schedulers = await queues.reminders.getJobSchedulers(0, -1, true);
    expect(schedulers.map((entry) => entry.key).sort()).toEqual([
      reminderSchedulerId('rem-1'),
      reminderSchedulerId('rem-2'),
    ]);
    const rem1 = schedulers.find((entry) => entry.key === reminderSchedulerId('rem-1'));
    expect(rem1).toMatchObject({
      key: 'reminder-scheduler-rem-1',
      name: JOB_NAMES.planCycleReminders,
      pattern: '0 9 * * *',
      tz: 'Africa/Cairo',
      template: {
        data: { circleId: 'rem-1', correlationId: 'system' },
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
          removeOnFail: false,
        },
      },
    });
    expect(rem1?.next).toEqual(expect.any(Number));
    expect(await queues.reminders.getJobSchedulersCount()).toBe(2);

    // A second sync without changes is idempotent.
    expect(await scheduler.sync()).toEqual({ upserted: 2, removed: 0 });
    schedulers = await queues.reminders.getJobSchedulers(0, -1, true);
    expect(schedulers).toHaveLength(2);

    await circles.save(
      makeCircle({ id: 'rem-1', reminderSettings: { enabled: false, daysBeforeDue: 3 } }),
    );
    await circles.save(makeCircle({ id: 'rem-2', status: 'completed' }));
    await circles.save(makeCircle({ id: 'rem-3' }));

    expect(await scheduler.sync()).toEqual({ upserted: 1, removed: 2 });
    schedulers = await queues.reminders.getJobSchedulers(0, -1, true);
    expect(schedulers.map((entry) => entry.key)).toEqual([reminderSchedulerId('rem-3')]);
    expect(await queues.reminders.getJobSchedulersCount()).toBe(1);
    const syncLogs = captured
      .entries()
      .filter((entry) => entry.message === 'Reminder schedulers synced');
    expect(syncLogs.map((entry) => ({ upserted: entry.upserted, removed: entry.removed }))).toEqual(
      [
        { upserted: 2, removed: 0 },
        { upserted: 2, removed: 0 },
        { upserted: 1, removed: 2 },
      ],
    );
  });

  it('enqueues deterministic reminder jobs that deduplicate and carry correlation ids', async () => {
    const reminderQueue = new BullReminderQueue(queues.reminders, 50);

    await reminderQueue.enqueueReminder({
      circleId: 'circle-1',
      cycleNumber: 2,
      turnId: 'turn-1',
      dateKey: '2026-04-07',
    });
    await reminderQueue.enqueueReminder({
      circleId: 'circle-1',
      cycleNumber: 2,
      turnId: 'turn-1',
      dateKey: '2026-04-07',
    });
    const jobId = reminderJobId({
      circleId: 'circle-1',
      cycleNumber: 2,
      turnId: 'turn-1',
      dateKey: '2026-04-07',
    });
    expect(jobId).toBe('reminder-circle-1-2-turn-1-2026-04-07');

    const job = await queues.reminders.getJob(jobId);
    expect(job?.id).toBe(jobId);
    expect(jobId).not.toContain(':');
    expect(job?.name).toBe(JOB_NAMES.sendPaymentReminder);
    expect(job?.data).toEqual({
      circleId: 'circle-1',
      cycleNumber: 2,
      turnId: 'turn-1',
      dateKey: '2026-04-07',
      correlationId: 'system',
    });
    expect(job?.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 50, jitter: 0.2 },
      removeOnComplete: { count: 1000 },
    });
    expect(job?.opts.removeOnFail).toBe(false);
    expect(await queues.reminders.getJobs(['waiting', 'delayed'])).toHaveLength(1);

    await runWithCorrelationId('corr-123', () =>
      reminderQueue.enqueueReminder({
        circleId: 'circle-1',
        cycleNumber: 2,
        turnId: 'turn-2',
        dateKey: '2026-04-07',
      }),
    );
    const secondJob = await queues.reminders.getJob(
      reminderJobId({
        circleId: 'circle-1',
        cycleNumber: 2,
        turnId: 'turn-2',
        dateKey: '2026-04-07',
      }),
    );
    expect(secondJob?.data).toMatchObject({ turnId: 'turn-2', correlationId: 'corr-123' });
  });

  it('re-checks payments at run time and propagates correlation ids through plan and reminder jobs', async () => {
    const context = createTestContext();
    context.clock = new FixedClock(REMINDER_DAY_CAIRO);
    await context.circles.save(makeCircle({ id: 'circle-1' }));
    await context.memberships.save(makeMembership('m1', 'circle-1', 'user-1'));
    await context.memberships.save(makeMembership('m2', 'circle-1', 'user-2'));
    await context.memberships.save(makeMembership('m3', 'circle-1', 'user-3'));
    await context.turns.replaceForCircle('circle-1', [
      makeTurn('t1', 'circle-1', 'm1', 1),
      makeTurn('t2', 'circle-1', 'm2', 2),
      makeTurn('t3', 'circle-1', 'm3', 3),
    ]);

    const notificationAdapter = new LogNotificationAdapter(captured.logger);
    const reminderQueue = new BullReminderQueue(queues.reminders, 50);
    const planUseCase = new PlanCycleRemindersUseCase({
      circles: context.circles,
      turns: context.turns,
      payments: context.payments,
      reminderQueue,
      clock: context.clock,
    });
    const sendUseCase = new SendPaymentReminderUseCase({
      circles: context.circles,
      turns: context.turns,
      memberships: context.memberships,
      payments: context.payments,
      notifications: notificationAdapter,
    });

    const planned = await planUseCase.execute({ circleId: 'circle-1' });
    expect(planned).toEqual({ scheduled: 3, reason: null });

    // Paid after the reminders were scheduled but before the worker runs.
    await context.payments.save(makePayment('circle-1', 't1'));

    const worker = createReminderWorker({
      connection: workerConnection(redisServer.url),
      planUseCase,
      sendUseCase,
      logger: captured.logger,
      autorun: false,
    });
    let runError: unknown;
    const run = worker.run().catch((error: unknown) => {
      runError = error;
    });
    try {
      const reminderIds = [
        reminderJobId({
          circleId: 'circle-1',
          cycleNumber: 1,
          turnId: 't1',
          dateKey: '2026-03-07',
        }),
        reminderJobId({
          circleId: 'circle-1',
          cycleNumber: 1,
          turnId: 't2',
          dateKey: '2026-03-07',
        }),
        reminderJobId({
          circleId: 'circle-1',
          cycleNumber: 1,
          turnId: 't3',
          dateKey: '2026-03-07',
        }),
      ];
      for (const id of reminderIds) {
        await waitFor(
          async () => (await (await queues.reminders.getJob(id))?.getState()) === 'completed',
          { description: `reminder job ${id} completed`, intervalMs: 10 },
        );
      }

      const sentLogs = (): Array<Record<string, unknown>> =>
        captured.entries().filter((entry) => entry.message === 'Payment reminder sent');
      expect(sentLogs()).toHaveLength(2);
      expect(
        sentLogs()
          .map((entry) => entry.turnId)
          .sort(),
      ).toEqual(['t2', 't3']);
      expect(sentLogs().find((entry) => entry.turnId === 't2')).toMatchObject({
        level: 'info',
        circleId: 'circle-1',
        circleName: 'Family circle',
        cycleNumber: 1,
        dueDate: '2026-03-10T16:00:00.000Z',
        membershipId: 'm2',
        userId: 'user-2',
        correlationId: 'system',
      });
      expect(sentLogs().some((entry) => entry.turnId === 't1')).toBe(false);

      // A plan job processed by the worker picks up its correlation id for children.
      await context.circles.save(makeCircle({ id: 'circle-2', name: 'Second circle' }));
      await context.memberships.save(makeMembership('m4', 'circle-2', 'user-4'));
      await context.turns.replaceForCircle('circle-2', [makeTurn('t4', 'circle-2', 'm4', 1)]);
      await queues.reminders.add(
        JOB_NAMES.planCycleReminders,
        { circleId: 'circle-2', correlationId: 'corr-plan-2' },
        buildJobOptions({ jobId: 'plan-circle-2', attempts: 1 }),
      );

      const childJobId = reminderJobId({
        circleId: 'circle-2',
        cycleNumber: 1,
        turnId: 't4',
        dateKey: '2026-03-07',
      });
      await waitFor(async () => (await queues.reminders.getJob(childJobId)) !== undefined, {
        description: 'planned reminder job for circle-2',
        intervalMs: 10,
      });
      await waitFor(
        async () => (await (await queues.reminders.getJob(childJobId))?.getState()) === 'completed',
        { description: 'circle-2 reminder completed', intervalMs: 10 },
      );
      await waitFor(() => sentLogs().some((entry) => entry.circleId === 'circle-2'), {
        description: 'circle-2 notification logged',
        intervalMs: 10,
      });
      expect(sentLogs().find((entry) => entry.circleId === 'circle-2')).toMatchObject({
        circleName: 'Second circle',
        membershipId: 'm4',
        userId: 'user-4',
        correlationId: 'corr-plan-2',
      });
    } finally {
      await worker.close();
      await run;
    }
    expect(runError).toBeUndefined();
  });
});
