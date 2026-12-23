import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RedisEventBus } from '../../../src/infrastructure/events/redisEventBus';
import {
  closeRedisClient,
  createRedisSubscriber,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

class FakeSubscriber {
  readonly messageListeners: Array<(channel: string, message: string) => void> = [];
  readonly subscribeCalls: string[] = [];
  readonly unsubscribeCalls: string[] = [];
  readonly failChannels = new Set<string>();
  subscribeGate: Promise<void> | null = null;

  on(event: 'message', listener: (channel: string, message: string) => void): this {
    if (event === 'message') {
      this.messageListeners.push(listener);
    }
    return this;
  }

  async subscribe(channel: string): Promise<number> {
    this.subscribeCalls.push(channel);
    if (this.subscribeGate) {
      await this.subscribeGate;
    }
    if (this.failChannels.has(channel)) {
      throw new Error(`SUBSCRIBE failed for ${channel}`);
    }
    return 1;
  }

  async unsubscribe(channel: string): Promise<number> {
    this.unsubscribeCalls.push(channel);
    return 0;
  }

  emit(channel: string, message: string): void {
    for (const listener of this.messageListeners) {
      listener(channel, message);
    }
  }
}

function asRedisClient(subscriber: FakeSubscriber): RedisClient {
  return subscriber as unknown as RedisClient;
}

describe('RedisEventBus channel multiplexing', () => {
  it('shares one in-flight subscribe across concurrent subscribers and unsubscribes after the last closes', async () => {
    const fake = new FakeSubscriber();
    let releaseGate: (() => void) | undefined;
    fake.subscribeGate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const captured = createTestLogger();
    const bus = new RedisEventBus(asRedisClient(fake), captured.logger);
    const channel = 'jam3ya:circle:fake-1';
    const receivedFirst: string[] = [];
    const receivedSecond: string[] = [];

    const first = bus.subscribe(channel, (message) => receivedFirst.push(message));
    const second = bus.subscribe(channel, (message) => receivedSecond.push(message));
    expect(fake.subscribeCalls).toEqual([channel]);

    const settledEarly = await Promise.race([
      first.then(() => true),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), 10);
      }),
    ]);
    expect(settledEarly).toBe(false);

    releaseGate?.();
    const [firstSubscription, secondSubscription] = await Promise.all([first, second]);
    expect(fake.subscribeCalls).toEqual([channel]);

    fake.emit(channel, 'one');
    expect(receivedFirst).toEqual(['one']);
    expect(receivedSecond).toEqual(['one']);

    await firstSubscription.close();
    fake.emit(channel, 'two');
    expect(receivedFirst).toEqual(['one']);
    expect(receivedSecond).toEqual(['one', 'two']);
    expect(fake.unsubscribeCalls).toEqual([]);

    await secondSubscription.close();
    await secondSubscription.close();
    expect(fake.unsubscribeCalls).toEqual([channel]);

    fake.subscribeGate = null;
    const thirdSubscription = await bus.subscribe(channel, (message) =>
      receivedFirst.push(message),
    );
    expect(fake.subscribeCalls).toEqual([channel, channel]);
    fake.emit(channel, 'three');
    expect(receivedFirst).toEqual(['one', 'three']);
    await thirdSubscription.close();
    expect(fake.unsubscribeCalls).toEqual([channel, channel]);
  });

  it('cleans up after a failed subscribe so retrying works and isolates throwing handlers', async () => {
    const fake = new FakeSubscriber();
    const captured = createTestLogger();
    const bus = new RedisEventBus(asRedisClient(fake), captured.logger);
    const channel = 'jam3ya:circle:fake-2';
    fake.failChannels.add(channel);

    const first = bus.subscribe(channel, () => undefined);
    const second = bus.subscribe(channel, () => undefined);
    await expect(first).rejects.toThrow(`SUBSCRIBE failed for ${channel}`);
    await expect(second).rejects.toThrow(`SUBSCRIBE failed for ${channel}`);
    expect(fake.subscribeCalls).toEqual([channel]);

    fake.failChannels.delete(channel);
    const received: string[] = [];
    const healthy = await bus.subscribe(channel, (message) => received.push(message));
    expect(fake.subscribeCalls).toEqual([channel, channel]);
    const throwing = await bus.subscribe(channel, () => {
      throw new Error('handler crashed');
    });

    fake.emit('unrelated:channel', 'ignored');
    fake.emit(channel, 'delivered');
    expect(received).toEqual(['delivered']);
    const failureLogs = captured
      .entries()
      .filter((entry) => entry.message === 'Event bus handler failed');
    expect(failureLogs).toHaveLength(1);
    expect(failureLogs[0]).toMatchObject({
      level: 'warn',
      error: { name: 'Error', message: 'handler crashed' },
    });

    await throwing.close();
    await healthy.close();
    expect(fake.unsubscribeCalls).toEqual([channel]);
  });
});

describe('RedisEventBus with a real Redis subscriber', () => {
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let subscriber: RedisClient;

  beforeAll(async () => {
    redisServer = await setupRedisTestServer();
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    subscriber = createRedisSubscriber(redisServer.url);
  });

  beforeEach(async () => {
    await rawRedis.flushdb();
  });

  afterAll(async () => {
    await closeRedisClient(subscriber);
    await rawRedis.quit();
    await redisServer.stop();
  });

  it('delivers published messages to all channel subscribers and unsubscribes when idle', async () => {
    const captured = createTestLogger();
    const bus = new RedisEventBus(subscriber, captured.logger);
    const channel = 'jam3ya:circle:real-1';
    const receivedFirst: string[] = [];
    const receivedSecond: string[] = [];

    const [firstSubscription, secondSubscription] = await Promise.all([
      bus.subscribe(channel, (message) => receivedFirst.push(message)),
      bus.subscribe(channel, (message) => receivedSecond.push(message)),
    ]);

    const firstMessage = JSON.stringify({ eventId: 'event-1', type: 'payment.recorded' });
    expect(await rawRedis.publish(channel, firstMessage)).toBe(1);
    await waitFor(
      () =>
        receivedFirst.length === 1 &&
        receivedSecond.length === 1 &&
        receivedFirst[0] === firstMessage &&
        receivedSecond[0] === firstMessage,
      { description: 'both channel handlers receive the published message' },
    );

    await firstSubscription.close();
    const secondMessage = JSON.stringify({ eventId: 'event-2', type: 'payout.recorded' });
    expect(await rawRedis.publish(channel, secondMessage)).toBe(1);
    await waitFor(() => receivedSecond.length === 2, {
      description: 'remaining handler receives the second message',
    });
    expect(receivedFirst).toEqual([firstMessage]);
    expect(receivedSecond).toEqual([firstMessage, secondMessage]);

    await secondSubscription.close();
    await waitFor(async () => (await rawRedis.publish(channel, '{}')) === 0, {
      description: 'channel unsubscribed after last handler closes',
    });

    const replayed: string[] = [];
    const thirdSubscription = await bus.subscribe(channel, (message) => replayed.push(message));
    expect(await rawRedis.publish(channel, 'third')).toBe(1);
    await waitFor(() => replayed.length === 1 && replayed[0] === 'third', {
      description: 'resubscribed handler receives messages',
    });
    await thirdSubscription.close();
    await waitFor(async () => (await rawRedis.publish(channel, '{}')) === 0, {
      description: 'channel unsubscribed again',
    });
  });
});
