import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';

import type { IdempotencyLock } from '../../../application/ports/IdempotencyLock';
import type { IdempotencyContext } from '../../../application/use-cases/shared/idempotency';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ServiceUnavailableError,
  UnauthenticatedError,
} from '../../../domain/errors/AppError';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      idempotency?: IdempotencyContext;
    }
  }
}

export const IDEMPOTENCY_LOCK_TTL_MS = 30_000;

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,200}$/;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) {
        sorted[key] = canonicalize(item);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value ?? {}));
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

export function idempotencyRoute(request: Request): string {
  const path = request.originalUrl.split('?')[0] ?? request.path;
  return `${request.method.toUpperCase()} ${path}`;
}

export interface IdempotencyMiddlewareDependencies {
  lock: IdempotencyLock;
  ttlMs?: number;
}

/**
 * Requires an Idempotency-Key on write routes, computes the canonical request
 * hash and holds an in-flight Redis lock for the user + route + key scope.
 * The lock is released through compare-and-delete on response finish or close,
 * so transient failures and aborted requests can be retried. Completed
 * responses are stored transactionally by the use case.
 */
export function requireIdempotency({
  lock,
  ttlMs = IDEMPOTENCY_LOCK_TTL_MS,
}: IdempotencyMiddlewareDependencies): RequestHandler {
  return async (request, response, next) => {
    try {
      const userId = request.auth?.sub;
      if (!userId) {
        throw new UnauthenticatedError();
      }

      const rawKey = request.header('idempotency-key')?.trim();
      if (!rawKey) {
        throw new BadRequestError('Idempotency-Key header is required');
      }
      if (!IDEMPOTENCY_KEY_PATTERN.test(rawKey)) {
        throw new BadRequestError(
          'Idempotency-Key must be 1 to 200 visible ASCII characters without spaces',
        );
      }

      const route = idempotencyRoute(request);
      const requestHash = hashRequestBody(request.body);
      const lockKey = `idem:lock:${userId}:${route}:${rawKey}`;

      let token: string | null;
      try {
        token = await lock.acquire(lockKey, ttlMs);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        throw new ServiceUnavailableError('Idempotency lock store is unavailable', error);
      }
      if (token === null) {
        throw new ConflictError('A request with this Idempotency-Key is already in progress');
      }

      request.idempotency = { userId, route, key: rawKey, requestHash };
      releaseOnResponse(response, lock, lockKey, token);
      next();
    } catch (error) {
      next(error);
    }
  };
}

function releaseOnResponse(
  response: Response,
  lock: IdempotencyLock,
  lockKey: string,
  token: string,
): void {
  let released = false;
  const release = (): void => {
    if (released) {
      return;
    }
    released = true;
    void lock.release(lockKey, token).catch(() => undefined);
  };
  response.once('finish', release);
  response.once('close', release);
}
