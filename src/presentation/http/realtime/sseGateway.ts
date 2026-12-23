import type { Request, RequestHandler, Response } from 'express';

import type { EventBus, EventSubscription } from '../../../application/ports/EventBus';
import type { MembershipRepository } from '../../../application/ports/repositories/MembershipRepository';
import type { AuthorizeCircleStreamUseCase } from '../../../application/use-cases/circles/AuthorizeCircleStreamUseCase';
import {
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthenticatedError,
} from '../../../domain/errors/AppError';
import { circleChannel } from '../../../infrastructure/events/channels';
import { serializeError, type Logger } from '../../../infrastructure/observability/logger';

export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
export const DEFAULT_SSE_MEMBERSHIP_CHECK_MS = 30_000;
export const DEFAULT_MAX_SSE_CONNECTIONS_PER_USER = 5;

export interface SseGatewayDependencies {
  eventBus: EventBus;
  authorize: AuthorizeCircleStreamUseCase;
  memberships: MembershipRepository;
  logger: Logger;
  heartbeatMs?: number;
  membershipCheckMs?: number;
  maxConnectionsPerUser?: number;
}

function formatEvent(eventId: string | undefined, type: string, data: string): string {
  const lines: string[] = [];
  if (eventId !== undefined) {
    lines.push(`id: ${eventId.replace(/[\r\n]/g, ' ')}`);
  }
  lines.push(`event: ${type.replace(/[\r\n]/g, ' ')}`);
  for (const line of data.split(/\r?\n/)) {
    lines.push(`data: ${line}`);
  }
  lines.push('', '');
  return lines.join('\n');
}

function tryParseEvent(message: string): { eventId?: string; type: string } | null {
  try {
    const parsed: unknown = JSON.parse(message);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const record = parsed as { eventId?: unknown; type?: unknown };
    const type =
      typeof record.type === 'string' && record.type.length > 0 ? record.type : 'message';
    return typeof record.eventId === 'string' && record.eventId.length > 0
      ? { eventId: record.eventId, type }
      : { type };
  } catch {
    return null;
  }
}

function writeSafely(response: Response, chunk: string): void {
  if (response.writableEnded || response.destroyed) {
    return;
  }
  response.write(chunk);
}

/**
 * Server-Sent Events gateway. Authentication and membership checks happen
 * before any stream headers are written; subscriptions are multiplexed over
 * the Redis Pub/Sub EventBus and torn down on disconnect, heartbeat failures,
 * token expiry or membership removal. Events are not replayed: clients refetch
 * circle state after reconnecting.
 */
export class SseGateway {
  private readonly connectionsByUser = new Map<string, number>();
  private readonly heartbeatMs: number;
  private readonly membershipCheckMs: number;
  private readonly maxConnectionsPerUser: number;

  constructor(private readonly deps: SseGatewayDependencies) {
    this.heartbeatMs = deps.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;
    this.membershipCheckMs = deps.membershipCheckMs ?? DEFAULT_SSE_MEMBERSHIP_CHECK_MS;
    this.maxConnectionsPerUser = deps.maxConnectionsPerUser ?? DEFAULT_MAX_SSE_CONNECTIONS_PER_USER;
  }

  activeConnectionCount(userId: string): number {
    return this.connectionsByUser.get(userId) ?? 0;
  }

  handler(): RequestHandler {
    return (request, response, next) => {
      void this.openStream(request, response).catch(next);
    };
  }

  private async openStream(request: Request, response: Response): Promise<void> {
    const claims = request.auth;
    if (!claims) {
      throw new UnauthenticatedError();
    }
    const circleId = String(request.params.circleId ?? '');
    const actorId = claims.sub;

    await this.deps.authorize.execute({ actorId, circleId });

    // The client may have disconnected while authorization was in flight.
    if (response.destroyed || request.destroyed || request.aborted) {
      return;
    }

    const currentConnections = this.connectionsByUser.get(actorId) ?? 0;
    if (currentConnections >= this.maxConnectionsPerUser) {
      throw new TooManyRequestsError('Too many concurrent streams for this user');
    }
    this.connectionsByUser.set(actorId, currentConnections + 1);

    let closed = false;
    let membershipCheckInFlight = false;
    let subscription: EventSubscription | null = null;
    const timers: {
      heartbeat?: NodeJS.Timeout;
      membership?: NodeJS.Timeout;
      expiry?: NodeJS.Timeout;
    } = {};

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (timers.heartbeat) {
        clearInterval(timers.heartbeat);
      }
      if (timers.membership) {
        clearInterval(timers.membership);
      }
      if (timers.expiry) {
        clearTimeout(timers.expiry);
      }
      response.removeListener('close', cleanup);
      response.removeListener('error', cleanup);
      request.removeListener('aborted', cleanup);
      this.decrementConnections(actorId);
      if (subscription) {
        void subscription.close().catch((error: unknown) => {
          this.deps.logger.warn('Failed to close realtime subscription', {
            circleId,
            error: serializeError(error),
          });
        });
      }
    };

    const closeStream = (reason: string): void => {
      if (closed) {
        return;
      }
      writeSafely(response, formatEvent(undefined, 'close', JSON.stringify({ reason })));
      cleanup();
      if (!response.writableEnded) {
        response.end();
      }
    };

    response.once('close', cleanup);
    response.once('error', cleanup);
    request.once('aborted', cleanup);

    try {
      subscription = await this.deps.eventBus.subscribe(circleChannel(circleId), (message) => {
        if (closed) {
          return;
        }
        const event = tryParseEvent(message);
        if (!event) {
          this.deps.logger.warn('Ignoring malformed realtime event', { circleId });
          return;
        }
        writeSafely(response, formatEvent(event.eventId, event.type, message));
      });
    } catch (error) {
      cleanup();
      throw new ServiceUnavailableError('Realtime subscription is unavailable', error);
    }

    if (closed) {
      // The client disconnected while the subscription was being created.
      void subscription.close().catch(() => undefined);
      return;
    }

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    response.write(': connected\n\n');

    timers.heartbeat = setInterval(() => {
      writeSafely(response, ': heartbeat\n\n');
    }, this.heartbeatMs);
    timers.heartbeat.unref();

    timers.membership = setInterval(() => {
      if (closed || membershipCheckInFlight) {
        return;
      }
      membershipCheckInFlight = true;
      void this.deps.memberships
        .findByCircleAndUser(circleId, actorId)
        .then((membership) => {
          if (!closed && membership === null) {
            closeStream('membership_removed');
          }
        })
        .catch((error: unknown) => {
          this.deps.logger.warn('Failed to verify stream membership', {
            circleId,
            error: serializeError(error),
          });
        })
        .finally(() => {
          membershipCheckInFlight = false;
        });
    }, this.membershipCheckMs);
    timers.membership.unref();

    const expiryDelayMs = Math.max(0, claims.exp * 1000 - Date.now());
    timers.expiry = setTimeout(() => {
      closeStream('token_expired');
    }, expiryDelayMs);
    timers.expiry.unref();
  }

  private decrementConnections(actorId: string): void {
    const current = this.connectionsByUser.get(actorId) ?? 0;
    if (current <= 1) {
      this.connectionsByUser.delete(actorId);
    } else {
      this.connectionsByUser.set(actorId, current - 1);
    }
  }
}
