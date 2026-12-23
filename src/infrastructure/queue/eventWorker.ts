import { Worker, type ConnectionOptions } from 'bullmq';

import { serializeError, type Logger } from '../observability/logger';
import { runWithCorrelationId } from '../observability/requestContext';
import { QUEUE_NAMES } from './jobNames';
import type { EventJobData } from '../events/outboxRelay';

export interface EventWorkerDependencies {
  connection: ConnectionOptions;
  logger: Logger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Consumes deterministic domain event jobs enqueued by the outbox relay.
 * Delivery is at least once; this worker logs the delivered envelope and
 * completes the job, so failures exercise retries and the DLQ path.
 */
export function createEventWorker(deps: EventWorkerDependencies): Worker<EventJobData> {
  const worker = new Worker<EventJobData>(
    QUEUE_NAMES.events,
    async (job) => {
      return runWithCorrelationId(job.data.correlationId || 'system', () => {
        deps.logger.info('Domain event delivered', {
          eventId: job.data.eventId,
          type: job.data.type,
          correlationId: job.data.correlationId,
        });
        return { delivered: true };
      });
    },
    {
      connection: deps.connection,
      concurrency: deps.concurrency ?? 5,
      ...(deps.autorun !== undefined ? { autorun: deps.autorun } : {}),
    },
  );

  worker.on('error', (error) => {
    deps.logger.error('Event worker error', { error: serializeError(error) });
  });

  return worker;
}
