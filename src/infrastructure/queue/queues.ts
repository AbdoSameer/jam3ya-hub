import { Queue, type ConnectionOptions } from 'bullmq';

import { serializeError, type Logger } from '../observability/logger';
import type { EventJobData } from '../events/outboxRelay';
import type { DeadLetterJobData } from './deadLetter';
import { QUEUE_NAMES, type ReminderJobData, type ReminderJobName } from './jobNames';

export interface QueueSet {
  events: Queue<EventJobData>;
  reminders: Queue<ReminderJobData, unknown, ReminderJobName>;
  deadLetters: Queue<DeadLetterJobData>;
}

export interface QueueSetOptions {
  connection: ConnectionOptions;
  logger: Logger;
}

/**
 * Creates the three BullMQ queues used by the API (admin DLQ inspection and
 * replay) and the worker process (outbox relay, reminders, dead letters).
 * Error listeners keep Redis outages from becoming uncaught EventEmitter
 * errors.
 */
export function createQueues({ connection, logger }: QueueSetOptions): QueueSet {
  const events = new Queue<EventJobData>(QUEUE_NAMES.events, { connection });
  const reminders = new Queue<ReminderJobData, unknown, ReminderJobName>(QUEUE_NAMES.reminders, {
    connection,
  });
  const deadLetters = new Queue<DeadLetterJobData>(QUEUE_NAMES.deadLetters, { connection });

  const logQueueError = (queueName: string) => (error: Error) => {
    logger.warn('Queue connection error', {
      queueName,
      error: serializeError(error),
    });
  };
  events.on('error', logQueueError(QUEUE_NAMES.events));
  reminders.on('error', logQueueError(QUEUE_NAMES.reminders));
  deadLetters.on('error', logQueueError(QUEUE_NAMES.deadLetters));

  return { events, reminders, deadLetters };
}

export async function closeQueues(queues: QueueSet): Promise<void> {
  await Promise.allSettled([
    queues.events.close(),
    queues.reminders.close(),
    queues.deadLetters.close(),
  ]);
}
