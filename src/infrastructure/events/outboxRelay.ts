import type { Job, Queue } from 'bullmq';

import type { OutboxRepository } from '../../application/ports/OutboxRepository';
import type { Clock } from '../../application/ports/Clock';
import { serializeError, type Logger } from '../observability/logger';
import { buildJobOptions } from '../queue/queueOptions';
import { JOB_NAMES } from '../queue/jobNames';
import type { RedisClient } from '../redis/redisClient';
import { circleChannel, circleIdFromPayload, type DomainEventEnvelope } from './channels';

export interface EventJobData {
  readonly eventId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly correlationId: string;
  readonly [key: string]: unknown;
}

export interface OutboxRelayDependencies {
  outbox: OutboxRepository;
  eventsQueue: Pick<Queue<EventJobData>, 'add'>;
  publisher: Pick<RedisClient, 'publish'>;
  clock: Clock;
  logger: Logger;
  backoffDelayMs?: number;
  claimStaleMs?: number;
  batchSize?: number;
}

const DEFAULT_CLAIM_STALE_MS = 30_000;
const DEFAULT_BATCH_SIZE = 100;

export function eventJobId(eventId: string): string {
  return `event-${eventId}`;
}

export function buildEventEnvelope(event: {
  eventId: string;
  type: string;
  payload: unknown;
  correlationId: string;
}): DomainEventEnvelope {
  return {
    eventId: event.eventId,
    type: event.type,
    payload: event.payload,
    correlationId: event.correlationId,
  };
}

/**
 * Claims pending outbox events atomically, enqueues a deterministic event job,
 * publishes the event to Redis Pub/Sub for SSE consumers, and only then marks
 * the event published. Crashes between steps cause at-least-once delivery;
 * consumers deduplicate with `eventId`.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;

  constructor(private readonly deps: OutboxRelayDependencies) {}

  async tick(): Promise<number> {
    const now = this.deps.clock.now();
    const staleBefore = new Date(
      now.getTime() - (this.deps.claimStaleMs ?? DEFAULT_CLAIM_STALE_MS),
    );
    let published = 0;
    const batchSize = this.deps.batchSize ?? DEFAULT_BATCH_SIZE;

    for (let index = 0; index < batchSize; index += 1) {
      const event = await this.deps.outbox.claimNext(now, staleBefore);
      if (!event) {
        break;
      }

      try {
        const circleId = circleIdFromPayload(event.payload);
        if (!circleId) {
          throw new Error('Outbox event payload has no circleId');
        }
        const job: Job<EventJobData> = await this.deps.eventsQueue.add(
          JOB_NAMES.deliverDomainEvent,
          {
            eventId: event.eventId,
            type: event.type,
            payload: event.payload,
            correlationId: event.correlationId,
          },
          buildJobOptions({
            ...(this.deps.backoffDelayMs !== undefined
              ? { backoffDelayMs: this.deps.backoffDelayMs }
              : {}),
            jobId: eventJobId(event.eventId),
          }),
        );
        void job;
        const envelope = buildEventEnvelope(event);
        await this.deps.publisher.publish(circleChannel(circleId), JSON.stringify(envelope));
        await this.deps.outbox.markPublished(event.eventId, this.deps.clock.now());
        published += 1;
      } catch (error) {
        this.deps.logger.error('Failed to relay outbox event', {
          eventId: event.eventId,
          error: serializeError(error),
        });
        break;
      }
    }
    return published;
  }

  start(intervalMs: number): void {
    if (this.timer) {
      return;
    }
    const run = (): void => {
      if (this.active) {
        return;
      }
      this.active = this.tick()
        .then(() => undefined)
        .catch((error: unknown) => {
          this.deps.logger.error('Outbox relay tick failed', { error: serializeError(error) });
        })
        .finally(() => {
          this.active = null;
        });
    };
    run();
    this.timer = setInterval(run, intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.active) {
      await this.active;
    }
  }
}
