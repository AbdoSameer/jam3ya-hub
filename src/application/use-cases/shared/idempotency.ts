import { InternalServerError, UnprocessableEntityError } from '../../../domain/errors/AppError';
import type { Clock } from '../../ports/Clock';
import type { IdempotencyRepository } from '../../ports/IdempotencyRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface IdempotencyContext {
  readonly userId: string;
  readonly route: string;
  readonly key: string;
  readonly requestHash: string;
}

export interface IdempotencyDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly idempotency: IdempotencyRepository;
  readonly clock: Clock;
}

interface StoredResponse {
  readonly statusCode: number;
  readonly body: unknown;
}

function parseStoredResponse(response: unknown): StoredResponse {
  if (
    typeof response !== 'object' ||
    response === null ||
    typeof (response as { statusCode?: unknown }).statusCode !== 'number' ||
    !Number.isInteger((response as { statusCode: number }).statusCode)
  ) {
    throw new InternalServerError('Stored idempotency response is invalid');
  }
  const candidate = response as { statusCode: number; body?: unknown };
  return { statusCode: candidate.statusCode, body: candidate.body };
}

/**
 * Runs a write use case inside a transaction. With an idempotency context, the
 * stored response is replayed when the key was already completed, a mismatched
 * request hash is rejected with 422, and the idempotency record is committed in
 * the same transaction as the business writes. The in-flight Redis lock is
 * owned by the HTTP idempotency middleware and released on response finish.
 */
export async function runWrite<T>(
  deps: IdempotencyDependencies,
  context: IdempotencyContext | undefined,
  work: () => Promise<{ statusCode: number; body: T }>,
): Promise<T> {
  const execute = async (): Promise<T> => {
    if (!context) {
      return (await work()).body;
    }

    const now = deps.clock.now();
    const existing = await deps.idempotency.find(context.userId, context.route, context.key, now);
    if (existing) {
      if (existing.requestHash !== context.requestHash) {
        throw new UnprocessableEntityError('Idempotency-Key was reused with a different request');
      }
      return parseStoredResponse(existing.response).body as T;
    }

    const result = await work();
    await deps.idempotency.save({
      userId: context.userId,
      route: context.route,
      key: context.key,
      requestHash: context.requestHash,
      response: { statusCode: result.statusCode, body: result.body },
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
    });
    return result.body;
  };

  return deps.unitOfWork.runInTransaction(execute);
}
