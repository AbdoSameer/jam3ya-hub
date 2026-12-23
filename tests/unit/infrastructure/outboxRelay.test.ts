import type { Job, Queue } from 'bullmq';
import { describe, expect, it } from 'vitest';

import {
  buildEventEnvelope,
  eventJobId,
  OutboxRelay,
  type EventJobData,
} from '../../../src/infrastructure/events/outboxRelay';
import { circleChannel } from '../../../src/infrastructure/events/channels';
import { deadLetterJobId, replayJobId } from '../../../src/infrastructure/queue/deadLetter';
import {
  JOB_NAMES,
  reminderJobId,
  reminderSchedulerId,
} from '../../../src/infrastructure/queue/jobNames';
import { buildJobOptions } from '../../../src/infrastructure/queue/queueOptions';
import { InMemoryOutboxRepository, FixedClock } from '../../helpers/inMemoryRepositories';
import { createTestLogger } from '../../helpers/testLogger';

interface AddedJob {
  name: string;
  data: EventJobData;
  opts: Record<string, unknown>;
}

class FakeEventQueue {
  readonly added: AddedJob[] = [];
  fail = false;

  async add(name: string, data: EventJobData, opts: Record<string, unknown>): Promise<Job> {
    this.added.push({ name, data, opts });
    if (this.fail) {
      throw new Error('queue unavailable');
    }
    return { id: opts.jobId } as unknown as Job;
  }
}

class FakePublisher {
  readonly published: Array<{ channel: string; message: string }> = [];
  fail = false;

  async publish(channel: string, message: string): Promise<number> {
    if (this.fail) {
      throw new Error('publish failed');
    }
    this.published.push({ channel, message });
    return 1;
  }
}

function createRelay() {
  const outbox = new InMemoryOutboxRepository();
  const eventsQueue = new FakeEventQueue();
  const publisher = new FakePublisher();
  const clock = new FixedClock();
  const captured = createTestLogger();
  const relay = new OutboxRelay({
    outbox,
    eventsQueue: eventsQueue as unknown as Pick<Queue<EventJobData>, 'add'>,
    publisher,
    clock,
    logger: captured.logger,
  });
  return { outbox, eventsQueue, publisher, clock, relay, captured };
}

describe('OutboxRelay', () => {
  it('claims a pending event, enqueues a deterministic job, publishes and marks it published', async () => {
    const { outbox, eventsQueue, publisher, clock, relay } = createRelay();
    await outbox.append({
      type: 'payment.recorded',
      payload: { circleId: 'circle-1', payment: { id: 'payment-1' } },
    });
    const stored = outbox.all()[0];
    if (!stored) {
      throw new Error('Expected a stored outbox event');
    }

    expect(await relay.tick()).toBe(1);

    expect(eventsQueue.added).toEqual([
      {
        name: JOB_NAMES.deliverDomainEvent,
        data: {
          eventId: stored.eventId,
          type: 'payment.recorded',
          payload: { circleId: 'circle-1', payment: { id: 'payment-1' } },
          correlationId: 'system',
        },
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
          removeOnComplete: { count: 1000 },
          removeOnFail: false,
          jobId: eventJobId(stored.eventId),
        },
      },
    ]);
    expect(eventsQueue.added[0]?.opts.jobId).toBe(`event-${stored.eventId}`);
    expect(eventsQueue.added[0]?.opts.jobId).not.toContain(':');

    const envelope = buildEventEnvelope({
      eventId: stored.eventId,
      type: 'payment.recorded',
      payload: stored.payload,
      correlationId: 'system',
    });
    expect(publisher.published).toEqual([
      { channel: circleChannel('circle-1'), message: JSON.stringify(envelope) },
    ]);
    expect(outbox.all()[0]).toMatchObject({
      claimedAt: clock.now(),
      publishedAt: clock.now(),
    });

    expect(await relay.tick()).toBe(0);
    expect(eventsQueue.added).toHaveLength(1);
    expect(publisher.published).toHaveLength(1);
  });

  it('keeps an unpublished claim for stale reclaim when enqueueing fails', async () => {
    const { outbox, eventsQueue, publisher, clock, relay } = createRelay();
    await outbox.append({
      type: 'payment.recorded',
      payload: { circleId: 'circle-1' },
    });
    eventsQueue.fail = true;

    expect(await relay.tick()).toBe(0);
    expect(outbox.all()[0]).toMatchObject({ claimedAt: clock.now(), publishedAt: null });
    expect(publisher.published).toHaveLength(0);

    expect(await relay.tick()).toBe(0);
    expect(eventsQueue.added).toHaveLength(1);

    clock.advance(29_999);
    eventsQueue.fail = false;
    expect(await relay.tick()).toBe(0);
    expect(eventsQueue.added).toHaveLength(1);

    clock.advance(2);
    expect(await relay.tick()).toBe(1);
    expect(outbox.all()[0]?.publishedAt).toEqual(clock.now());
    expect(eventsQueue.added[1]?.opts.jobId).toBe(eventsQueue.added[0]?.opts.jobId);
    expect(publisher.published).toHaveLength(1);
  });

  it('re-enqueues with the same job id after a publish failure and marks published after retry', async () => {
    const { outbox, eventsQueue, publisher, clock, relay } = createRelay();
    await outbox.append({
      type: 'payout.recorded',
      payload: { circleId: 'circle-2', payout: { id: 'payout-1' } },
    });
    publisher.fail = true;

    expect(await relay.tick()).toBe(0);
    expect(outbox.all()[0]?.publishedAt).toBeNull();
    expect(eventsQueue.added).toHaveLength(1);

    clock.advance(30_001);
    publisher.fail = false;
    expect(await relay.tick()).toBe(1);
    expect(eventsQueue.added).toHaveLength(2);
    expect(eventsQueue.added[0]?.opts.jobId).toBe(eventsQueue.added[1]?.opts.jobId);
    expect(publisher.published).toHaveLength(1);
    expect(outbox.all()[0]?.publishedAt).toEqual(clock.now());
  });

  it('logs and skips events without a circleId without enqueueing or publishing', async () => {
    const { outbox, eventsQueue, publisher, relay, captured } = createRelay();
    await outbox.append({ type: 'mystery', payload: { something: true } });

    expect(await relay.tick()).toBe(0);
    expect(eventsQueue.added).toHaveLength(0);
    expect(publisher.published).toHaveLength(0);
    expect(outbox.all()[0]?.publishedAt).toBeNull();
    expect(
      captured
        .entries()
        .some(
          (entry) => entry.level === 'error' && entry.message === 'Failed to relay outbox event',
        ),
    ).toBe(true);
  });
});

describe('queue naming and job options', () => {
  it('builds five-attempt exponential backoff with jitter and keeps failed jobs', () => {
    expect(buildJobOptions()).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 60_000, jitter: 0.2 },
      removeOnComplete: { count: 1000 },
      removeOnFail: false,
    });
    expect(buildJobOptions({ jobId: 'job-1', backoffDelayMs: 10, attempts: 2, delay: 50 })).toEqual(
      {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10, jitter: 0.2 },
        removeOnComplete: { count: 1000 },
        removeOnFail: false,
        jobId: 'job-1',
        delay: 50,
      },
    );
  });

  it('uses deterministic hyphen-separated job and scheduler identifiers', () => {
    expect(reminderSchedulerId('circle-1')).toBe('reminder-scheduler-circle-1');
    expect(
      reminderJobId({
        circleId: 'circle-1',
        cycleNumber: 2,
        turnId: 'turn-1',
        dateKey: '2026-03-01',
      }),
    ).toBe('reminder-circle-1-2-turn-1-2026-03-01');
    expect(
      reminderJobId({
        circleId: 'c',
        cycleNumber: 1,
        turnId: 't',
        dateKey: 'd',
      }),
    ).not.toContain(':');
    expect(deadLetterJobId('domain-events', 'job:with:colons')).toBe(
      'dlq-domain-events-job-with-colons',
    );
    expect(replayJobId('dlq-domain-events-job-1')).toBe('replay-dlq-domain-events-job-1');
  });
});
