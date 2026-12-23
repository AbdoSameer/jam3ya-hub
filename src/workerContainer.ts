import { PlanCycleRemindersUseCase } from './application/use-cases/reminders/PlanCycleRemindersUseCase';
import { SendPaymentReminderUseCase } from './application/use-cases/reminders/SendPaymentReminderUseCase';
import type { Env } from './config/env';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { MongoUnitOfWork } from './infrastructure/db/mongoUnitOfWork';
import { MongoCircleRepository } from './infrastructure/db/repositories/MongoCircleRepository';
import { MongoMembershipRepository } from './infrastructure/db/repositories/MongoMembershipRepository';
import { MongoOutboxRepository } from './infrastructure/db/repositories/MongoOutboxRepository';
import { MongoPaymentRepository } from './infrastructure/db/repositories/MongoPaymentRepository';
import { MongoTurnRepository } from './infrastructure/db/repositories/MongoTurnRepository';
import { OutboxRelay } from './infrastructure/events/outboxRelay';
import { LogNotificationAdapter } from './infrastructure/notifications/logNotifier';
import { createLogger, serializeError, type Logger } from './infrastructure/observability/logger';
import { BullReminderQueue } from './infrastructure/queue/bullReminderQueue';
import { DeadLetterService } from './infrastructure/queue/deadLetter';
import { createEventWorker } from './infrastructure/queue/eventWorker';
import { QUEUE_NAMES } from './infrastructure/queue/jobNames';
import { closeQueues, createQueues, type QueueSet } from './infrastructure/queue/queues';
import { ReminderScheduler } from './infrastructure/queue/reminderScheduler';
import { createReminderWorker } from './infrastructure/queue/reminderWorker';
import { queueConnection, workerConnection } from './infrastructure/redis/connectionOptions';
import {
  closeRedisClient,
  createRedisClient,
  type RedisClient,
} from './infrastructure/redis/redisClient';

export const DEFAULT_OUTBOX_RELAY_INTERVAL_MS = 1_000;
export const DEFAULT_REMINDER_SCHEDULER_SYNC_MS = 30_000;
export const DEFAULT_DLQ_SWEEP_INTERVAL_MS = 30_000;

export interface WorkerContainer {
  env: Env;
  logger: Logger;
  mongoConnection: MongoConnection;
  start: () => void;
  close: () => Promise<void>;
}

interface PeriodicTask {
  start: () => void;
  stop: () => Promise<void>;
}

function createPeriodicTask(
  name: string,
  intervalMs: number,
  task: () => Promise<unknown>,
  logger: Logger,
): PeriodicTask {
  let timer: NodeJS.Timeout | null = null;
  let active: Promise<void> | null = null;

  const run = (): void => {
    if (active) {
      return;
    }
    active = Promise.resolve()
      .then(task)
      .then(() => undefined)
      .catch((error: unknown) => {
        logger.error(`${name} tick failed`, { error: serializeError(error) });
      })
      .finally(() => {
        active = null;
      });
  };

  return {
    start: () => {
      if (timer) {
        return;
      }
      run();
      timer = setInterval(run, intervalMs);
      timer.unref();
    },
    stop: async () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (active) {
        await active;
      }
    },
  };
}

/**
 * Composition root for the background worker process. The worker runs the
 * outbox relay, consumes deterministic domain event jobs, schedules and sends
 * payment reminders, and copies final failures into the dead letter queue.
 */
export function createWorkerContainer(
  env: Env,
  overrides: { logger?: Logger } = {},
): WorkerContainer {
  const logger =
    overrides.logger ??
    createLogger({
      level: env.NODE_ENV === 'development' ? 'debug' : 'info',
    });

  const mongoConnection = new MongoConnection({
    uri: env.MONGODB_URI,
    logger,
    autoIndex: env.NODE_ENV !== 'production',
  });
  const unitOfWork = new MongoUnitOfWork();
  const clock = { now: () => new Date() };

  const circles = new MongoCircleRepository();
  const memberships = new MongoMembershipRepository();
  const turns = new MongoTurnRepository(unitOfWork);
  const payments = new MongoPaymentRepository();
  const outbox = new MongoOutboxRepository();

  const queues: QueueSet = createQueues({
    connection: queueConnection(env.REDIS_URL),
    logger,
  });
  const relayPublisher: RedisClient = createRedisClient(env.REDIS_URL, logger);

  const relay = new OutboxRelay({
    outbox,
    eventsQueue: queues.events,
    publisher: relayPublisher,
    clock,
    logger,
  });

  const reminderQueue = new BullReminderQueue(queues.reminders);
  const planReminders = new PlanCycleRemindersUseCase({
    circles,
    turns,
    payments,
    reminderQueue,
    clock,
  });
  const sendReminder = new SendPaymentReminderUseCase({
    circles,
    turns,
    memberships,
    payments,
    notifications: new LogNotificationAdapter(logger),
  });

  const eventWorker = createEventWorker({
    connection: workerConnection(env.REDIS_URL),
    logger,
    autorun: false,
  });
  const reminderWorker = createReminderWorker({
    connection: workerConnection(env.REDIS_URL),
    planUseCase: planReminders,
    sendUseCase: sendReminder,
    logger,
    autorun: false,
  });

  const deadLetters = new DeadLetterService({
    dlqQueue: queues.deadLetters,
    sourceQueues: {
      [QUEUE_NAMES.events]: queues.events,
      [QUEUE_NAMES.reminders]: queues.reminders,
    },
    clock,
    logger,
  });
  deadLetters.wireWorker(eventWorker, QUEUE_NAMES.events);
  deadLetters.wireWorker(reminderWorker, QUEUE_NAMES.reminders);

  const reminderScheduler = new ReminderScheduler({
    queue: queues.reminders,
    circles,
    logger,
  });

  const schedulerSync = createPeriodicTask(
    'Reminder scheduler sync',
    DEFAULT_REMINDER_SCHEDULER_SYNC_MS,
    () => reminderScheduler.sync(),
    logger,
  );
  const deadLetterSweep = createPeriodicTask(
    'Dead letter sweep',
    DEFAULT_DLQ_SWEEP_INTERVAL_MS,
    () => deadLetters.sweepFailedJobs(),
    logger,
  );

  let started = false;
  let closed = false;

  const start = (): void => {
    if (started || closed) {
      return;
    }
    started = true;
    // Workers start only after the process has connected to MongoDB.
    eventWorker.run().catch((error: unknown) => {
      if (!closed) {
        logger.error('Event worker stopped unexpectedly', { error: serializeError(error) });
      }
    });
    reminderWorker.run().catch((error: unknown) => {
      if (!closed) {
        logger.error('Reminder worker stopped unexpectedly', { error: serializeError(error) });
      }
    });
    relay.start(DEFAULT_OUTBOX_RELAY_INTERVAL_MS);
    schedulerSync.start();
    deadLetterSweep.start();
  };

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await Promise.allSettled([
      schedulerSync.stop(),
      deadLetterSweep.stop(),
      relay.stop(),
      eventWorker.close(),
      reminderWorker.close(),
    ]);
    await closeQueues(queues);
    await closeRedisClient(relayPublisher);
    await mongoConnection.disconnect();
  };

  return { env, logger, mongoConnection, start, close };
}
