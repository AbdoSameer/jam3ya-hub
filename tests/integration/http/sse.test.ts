import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import Redis from 'ioredis';
import { Types } from 'mongoose';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { signAccessToken } from '../../../src/infrastructure/auth/jwt';
import { circleChannel } from '../../../src/infrastructure/events/channels';
import { OutboxRelay } from '../../../src/infrastructure/events/outboxRelay';
import { RedisEventBus } from '../../../src/infrastructure/events/redisEventBus';
import { MembershipModel } from '../../../src/infrastructure/db/models';
import { createLogger } from '../../../src/infrastructure/observability/logger';
import { closeQueues, createQueues, type QueueSet } from '../../../src/infrastructure/queue/queues';
import { queueConnection } from '../../../src/infrastructure/redis/connectionOptions';
import {
  closeRedisClient,
  createRedisClient,
  createRedisSubscriber,
  type RedisClient,
} from '../../../src/infrastructure/redis/redisClient';
import { createHttpTestApi, type HttpTestApi } from '../../helpers/httpApi';
import {
  createHttpCircleScenario,
  recordHttpPayment,
  type HttpCircleScenario,
} from '../../helpers/httpCircleScenario';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import { setupRedisTestServer, type RedisTestServer } from '../../helpers/redisTestServer';
import { createTestLogger } from '../../helpers/testLogger';
import { waitFor } from '../../helpers/waitFor';

interface ParsedSseEvent {
  id?: string;
  event?: string;
  data?: string;
  comments: string[];
}

function parseSseEvents(raw: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  for (const frame of raw.split('\n\n')) {
    if (frame.trim().length === 0) {
      continue;
    }
    const parsed: ParsedSseEvent = { comments: [] };
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) {
        parsed.comments.push(line.slice(1).trim());
        continue;
      }
      const separator = line.indexOf(':');
      const field = separator === -1 ? line : line.slice(0, separator);
      const value = separator === -1 ? '' : line.slice(separator + 1).replace(/^ /, '');
      if (field === 'id') {
        parsed.id = value;
      } else if (field === 'event') {
        parsed.event = value;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }
    if (dataLines.length > 0) {
      parsed.data = dataLines.join('\n');
    }
    events.push(parsed);
  }
  return events;
}

class SseStream {
  private readonly controller = new AbortController();
  private buffer = '';
  private readerDone = false;
  private closedByClient = false;
  private resolveFinished!: () => void;
  private readonly finished = new Promise<void>((resolve) => {
    this.resolveFinished = resolve;
  });

  async open(url: string, token?: string): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (token !== undefined) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(url, { headers, signal: this.controller.signal });
    if (response.status === 200 && response.body) {
      void this.read(response.body);
    } else {
      this.readerDone = true;
      this.resolveFinished();
    }
    return response;
  }

  private async read(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        this.buffer += decoder.decode(value, { stream: true });
      }
    } catch {
      // Aborting the fetch rejects the pending read; treat it as a closed stream.
    } finally {
      this.readerDone = true;
      this.resolveFinished();
    }
  }

  raw(): string {
    return this.buffer;
  }

  async waitForText(text: string, timeoutMs = 5_000): Promise<string> {
    return waitFor(() => (this.buffer.includes(text) ? this.buffer : null), {
      timeoutMs,
      intervalMs: 15,
      description: `SSE text ${text}`,
    });
  }

  async waitForEvent(eventName: string, timeoutMs = 5_000): Promise<ParsedSseEvent> {
    return waitFor(
      () =>
        parseSseEvents(this.buffer).find(
          (event) => event.event === eventName && event.data !== undefined,
        ) ?? null,
      { timeoutMs, intervalMs: 15, description: `SSE event ${eventName}` },
    );
  }

  async waitForEnd(timeoutMs = 5_000): Promise<string> {
    await waitFor(() => this.readerDone, {
      timeoutMs,
      intervalMs: 15,
      description: 'SSE stream end',
    });
    return this.buffer;
  }

  async close(): Promise<void> {
    if (!this.closedByClient) {
      this.closedByClient = true;
      this.controller.abort();
    }
    await this.finished;
  }
}

async function withServer<T>(app: Express, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
      server.closeAllConnections();
    });
  }
}

describe('SSE circle stream gateway', () => {
  let mongo: MongoTestDb;
  let redisServer: RedisTestServer;
  let rawRedis: Redis;
  let publisher: RedisClient;
  let subscriber: RedisClient;
  let eventBus: RedisEventBus;
  let queues: QueueSet;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    redisServer = await setupRedisTestServer();
    rawRedis = new Redis(redisServer.url, { maxRetriesPerRequest: 2 });
    publisher = createRedisClient(redisServer.url, createLogger({ silent: true }));
    subscriber = createRedisSubscriber(redisServer.url, createLogger({ silent: true }));
    eventBus = new RedisEventBus(subscriber, createLogger({ silent: true }));
    queues = createQueues({
      connection: queueConnection(redisServer.url),
      logger: createLogger({ silent: true }),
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

  function createApi(
    options: {
      heartbeatMs?: number;
      membershipCheckMs?: number;
      maxConnectionsPerUser?: number;
    } = {},
  ): { api: HttpTestApi; logger: ReturnType<typeof createTestLogger> } {
    const logger = createTestLogger();
    const api = createHttpTestApi({
      logger: logger.logger,
      stream: { eventBus, ...options },
    });
    return { api, logger };
  }

  async function waitUntilUnsubscribed(circleId: string): Promise<void> {
    await waitFor(async () => (await rawRedis.publish(circleChannel(circleId), '{}')) === 0, {
      description: 'Redis channel unsubscribe after stream cleanup',
      intervalMs: 25,
    });
  }

  it('delivers recorded payments live from the outbox relay to circle members', async () => {
    const { api, logger } = createApi({ heartbeatMs: 60_000, membershipCheckMs: 60_000 });
    const scenario = await createHttpCircleScenario(api, { prefix: 'sse-live' });

    await withServer(api.app, async (baseUrl) => {
      const stream = new SseStream();
      try {
        const response = await stream.open(
          `${baseUrl}/api/v1/circles/${scenario.circleId}/stream`,
          scenario.memberA.accessToken,
        );
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('text/event-stream');
        expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
        expect(response.headers.get('connection')).toBe('keep-alive');
        expect(response.headers.get('x-accel-buffering')).toBe('no');
        await stream.waitForText(': connected');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(1);

        const recorded = await recordHttpPayment(api, scenario, {
          payerTurnId: scenario.turnIds[0] as string,
          idempotencyKey: 'live-pay-1',
        });
        expect(recorded.status).toBe(201);
        const requestCorrelationId = recorded.headers['x-correlation-id'] as string;
        expect(requestCorrelationId).toEqual(expect.any(String));
        const paymentId = recorded.body.payment.id as string;

        const relay = new OutboxRelay({
          outbox: api.deps.outbox,
          eventsQueue: queues.events,
          publisher,
          clock: api.deps.clock,
          logger: logger.logger,
        });
        // Activation and payment were both recorded in the outbox.
        expect(await relay.tick()).toBe(2);

        const activationEvent = await stream.waitForEvent('circle.activated');
        expect(JSON.parse(activationEvent.data as string)).toMatchObject({
          type: 'circle.activated',
          payload: { circleId: scenario.circleId, currentCycle: 1 },
        });

        const paymentEvent = await stream.waitForEvent('payment.recorded');
        expect(paymentEvent.id).toEqual(expect.any(String));
        const envelope = JSON.parse(paymentEvent.data as string) as {
          eventId: string;
          type: string;
          payload: { circleId: string; payment: { id: string; status: string } };
          correlationId: string;
        };
        expect(envelope).toMatchObject({
          eventId: paymentEvent.id,
          type: 'payment.recorded',
          correlationId: requestCorrelationId,
          payload: {
            circleId: scenario.circleId,
            payment: { id: paymentId, status: 'confirmed' },
          },
        });
        expect(await queues.events.getJob(`event-${envelope.eventId}`)).toBeDefined();

        const paymentsForMember = await request(api.app)
          .get(`/api/v1/circles/${scenario.circleId}/payments`)
          .set('Authorization', `Bearer ${scenario.memberB.accessToken}`);
        expect(paymentsForMember.status).toBe(200);
        expect(paymentsForMember.body.payments).toHaveLength(1);
        expect(paymentsForMember.body.payments[0].id).toBe(paymentId);
      } finally {
        await stream.close();
      }

      await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 0, {
        description: 'active connection cleanup',
        intervalMs: 15,
      });
      await waitUntilUnsubscribed(scenario.circleId);
    });
  });

  it('rejects unauthenticated and non-member subscriptions before opening a stream', async () => {
    const { api } = createApi({ heartbeatMs: 60_000, membershipCheckMs: 60_000 });
    const scenario = await createHttpCircleScenario(api, { prefix: 'sse-auth' });
    const outsider = await api.signUp({ email: 'sse-outsider@example.com' });
    const channel = circleChannel(scenario.circleId);

    await withServer(api.app, async (baseUrl) => {
      const url = `${baseUrl}/api/v1/circles/${scenario.circleId}/stream`;

      const noAuth = await fetch(url);
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get('content-type')).toContain('application/json');
      expect(await noAuth.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

      const queryToken = await fetch(
        `${url}?token=${encodeURIComponent(scenario.memberA.accessToken)}`,
      );
      expect(queryToken.status).toBe(401);
      expect(queryToken.headers.get('content-type')).toContain('application/json');

      const invalidBearer = await fetch(url, {
        headers: { Authorization: 'Bearer not-a-jwt' },
      });
      expect(invalidBearer.status).toBe(401);

      const rejected = await fetch(url, {
        headers: { Authorization: `Bearer ${outsider.accessToken}` },
      });
      expect(rejected.status).toBe(404);
      expect(rejected.headers.get('content-type')).toContain('application/json');
      expect(rejected.headers.get('content-type')).not.toContain('text/event-stream');
      expect(await rejected.json()).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Circle not found',
        correlationId: expect.any(String),
      });
      expect(api.gateway?.activeConnectionCount(outsider.userId)).toBe(0);
      expect(await rawRedis.publish(channel, '{}')).toBe(0);

      const stream = new SseStream();
      try {
        const opened = await stream.open(url, scenario.memberA.accessToken);
        expect(opened.status).toBe(200);
        expect(opened.headers.get('content-type')).toBe('text/event-stream');
        await stream.waitForText(': connected');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(1);

        const probe = JSON.stringify({ eventId: 'probe-1', type: 'probe', payload: {} });
        expect(await rawRedis.publish(channel, probe)).toBe(1);
        expect(await stream.waitForEvent('probe')).toMatchObject({
          id: 'probe-1',
          event: 'probe',
          data: probe,
        });
      } finally {
        await stream.close();
      }
      await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 0, {
        description: 'active connection cleanup',
      });
      await waitUntilUnsubscribed(scenario.circleId);
    });
  });

  it('enforces per-user connection limits, sends heartbeats and cleans up on disconnect', async () => {
    const { api } = createApi({
      heartbeatMs: 40,
      membershipCheckMs: 60_000,
      maxConnectionsPerUser: 2,
    });
    const scenario = await createHttpCircleScenario(api, { prefix: 'sse-limits' });

    await withServer(api.app, async (baseUrl) => {
      const url = `${baseUrl}/api/v1/circles/${scenario.circleId}/stream`;
      const first = new SseStream();
      const second = new SseStream();
      try {
        const firstResponse = await first.open(url, scenario.memberA.accessToken);
        expect(firstResponse.status).toBe(200);
        await first.waitForText(': connected');
        await first.waitForText(': heartbeat');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(1);

        const secondResponse = await second.open(url, scenario.memberA.accessToken);
        expect(secondResponse.status).toBe(200);
        await second.waitForText(': connected');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(2);

        const third = await fetch(url, {
          headers: { Authorization: `Bearer ${scenario.memberA.accessToken}` },
        });
        expect(third.status).toBe(429);
        expect(third.headers.get('content-type')).toContain('application/json');
        expect(await third.json()).toMatchObject({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many concurrent streams for this user',
          correlationId: expect.any(String),
        });
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(2);

        await first.close();
        await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 1, {
          description: 'closed stream releases its slot',
        });

        const replacement = new SseStream();
        try {
          const replacementResponse = await replacement.open(url, scenario.memberA.accessToken);
          expect(replacementResponse.status).toBe(200);
          await replacement.waitForText(': connected');
          expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(2);
        } finally {
          await replacement.close();
        }
      } finally {
        await first.close();
        await second.close();
      }

      await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 0, {
        description: 'all connections cleaned up',
        intervalMs: 15,
      });
      await waitUntilUnsubscribed(scenario.circleId);
    });
  });

  it('closes a stream when its access token expires', async () => {
    const { api } = createApi({ heartbeatMs: 60_000, membershipCheckMs: 60_000 });
    const scenario = await createHttpCircleScenario(api, { prefix: 'sse-expiry' });
    const shortLivedToken = signAccessToken(
      scenario.memberA.userId,
      'user',
      api.env.JWT_ACCESS_SECRET,
      2,
    );

    await withServer(api.app, async (baseUrl) => {
      const stream = new SseStream();
      try {
        const response = await stream.open(
          `${baseUrl}/api/v1/circles/${scenario.circleId}/stream`,
          shortLivedToken,
        );
        expect(response.status).toBe(200);
        await stream.waitForText(': connected');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(1);

        const closeEvent = await stream.waitForEvent('close', 6_000);
        expect(closeEvent.id).toBeUndefined();
        expect(JSON.parse(closeEvent.data as string)).toEqual({ reason: 'token_expired' });
        await stream.waitForEnd(2_000);
      } finally {
        await stream.close();
      }

      await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 0, {
        description: 'expired stream cleanup',
      });
      await waitUntilUnsubscribed(scenario.circleId);
    });
  });

  it('closes a stream when the member is removed from the circle', async () => {
    const { api } = createApi({ heartbeatMs: 60_000, membershipCheckMs: 50 });
    const scenario = await createHttpCircleScenario(api, { prefix: 'sse-removed' });

    await withServer(api.app, async (baseUrl) => {
      const stream = new SseStream();
      try {
        const response = await stream.open(
          `${baseUrl}/api/v1/circles/${scenario.circleId}/stream`,
          scenario.memberA.accessToken,
        );
        expect(response.status).toBe(200);
        await stream.waitForText(': connected');
        expect(api.gateway?.activeConnectionCount(scenario.memberA.userId)).toBe(1);

        const removed = await MembershipModel.deleteOne({
          _id: new Types.ObjectId(scenario.memberAMembershipId),
        }).exec();
        expect(removed.deletedCount).toBe(1);

        const closeEvent = await stream.waitForEvent('close', 5_000);
        expect(JSON.parse(closeEvent.data as string)).toEqual({ reason: 'membership_removed' });
        await stream.waitForEnd(2_000);
        expect(stream.raw()).not.toContain('payment.recorded');
      } finally {
        await stream.close();
      }

      await waitFor(() => api.gateway?.activeConnectionCount(scenario.memberA.userId) === 0, {
        description: 'removed member stream cleanup',
      });
      await waitUntilUnsubscribed(scenario.circleId);

      const ownCircleAfterRemoval = await request(api.app)
        .get(`/api/v1/circles/${scenario.circleId}`)
        .set('Authorization', `Bearer ${scenario.memberA.accessToken}`);
      expect(ownCircleAfterRemoval.status).toBe(404);
    });
  });

  it('rejects a member of another circle without subscribing to the channel', async () => {
    const { api } = createApi({ heartbeatMs: 60_000, membershipCheckMs: 60_000 });
    const scenarioA = await createHttpCircleScenario(api, { prefix: 'sse-iso-a' });
    const scenarioB = await createHttpCircleScenario(api, { prefix: 'sse-iso-b' });
    const channelA = circleChannel(scenarioA.circleId);

    await withServer(api.app, async (baseUrl) => {
      const rejected = await fetch(`${baseUrl}/api/v1/circles/${scenarioA.circleId}/stream`, {
        headers: { Authorization: `Bearer ${scenarioB.memberA.accessToken}` },
      });
      expect(rejected.status).toBe(404);
      expect(rejected.headers.get('content-type')).toContain('application/json');
      expect(await rejected.json()).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Circle not found',
      });
      expect(api.gateway?.activeConnectionCount(scenarioB.memberA.userId)).toBe(0);
      expect(await rawRedis.publish(channelA, '{}')).toBe(0);
    });
  });
});

export type { HttpCircleScenario };
