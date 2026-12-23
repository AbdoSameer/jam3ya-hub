import { describe, expect, it } from 'vitest';

import {
  IDEMPOTENCY_TTL_MS,
  runWrite,
  type IdempotencyContext,
} from '../../../src/application/use-cases/shared/idempotency';
import { expectAppError } from '../../helpers/assertions';
import { createTestContext } from '../../helpers/inMemoryRepositories';

const NOW = new Date('2026-01-01T10:00:00.000Z');

function createDeps() {
  const context = createTestContext();
  return {
    context,
    deps: {
      unitOfWork: context.unitOfWork,
      idempotency: context.idempotency,
      clock: context.clock,
    },
  };
}

function contextWith(overrides: Partial<IdempotencyContext> = {}): IdempotencyContext {
  return {
    userId: 'user-1',
    route: 'POST /api/v1/circles/c1/payments',
    key: 'key-1',
    requestHash: 'hash-1',
    ...overrides,
  };
}

describe('runWrite', () => {
  it('runs without an idempotency context and stores nothing', async () => {
    const { context, deps } = createDeps();
    let calls = 0;

    const result = await runWrite(deps, undefined, async () => {
      calls += 1;
      return { statusCode: 201, body: { payment: { id: 'p1' } } };
    });

    expect(result).toEqual({ payment: { id: 'p1' } });
    expect(calls).toBe(1);
    expect(context.idempotency.all()).toEqual([]);
  });

  it('stores the status and body and replays without running the work again', async () => {
    const { context, deps } = createDeps();
    let calls = 0;
    const work = async () => {
      calls += 1;
      return { statusCode: 201, body: { payment: { id: `p${calls}` } } };
    };

    const first = await runWrite(deps, contextWith(), work);
    const second = await runWrite(deps, contextWith(), work);

    expect(first).toEqual({ payment: { id: 'p1' } });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
    const records = context.idempotency.all();
    expect(records).toEqual([
      {
        userId: 'user-1',
        route: 'POST /api/v1/circles/c1/payments',
        key: 'key-1',
        requestHash: 'hash-1',
        response: { statusCode: 201, body: { payment: { id: 'p1' } } },
        expiresAt: new Date(NOW.getTime() + IDEMPOTENCY_TTL_MS),
      },
    ]);
  });

  it('rejects reuse of the same key with a different request hash with 422', async () => {
    const { deps } = createDeps();
    let calls = 0;
    const work = async () => {
      calls += 1;
      return { statusCode: 201, body: { payment: { id: 'p1' } } };
    };
    await runWrite(deps, contextWith(), work);

    await expectAppError(runWrite(deps, contextWith({ requestHash: 'hash-2' }), work), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Idempotency-Key was reused with a different request',
    });
    expect(calls).toBe(1);
  });

  it('re-executes and replaces the record once it has expired', async () => {
    const { context, deps } = createDeps();
    let calls = 0;
    const work = async () => {
      calls += 1;
      return { statusCode: 201, body: { payment: { id: `p${calls}` } } };
    };
    await runWrite(deps, contextWith(), work);

    context.clock.advance(IDEMPOTENCY_TTL_MS - 1);
    expect(await runWrite(deps, contextWith(), work)).toEqual({ payment: { id: 'p1' } });
    expect(calls).toBe(1);

    context.clock.advance(2);
    expect(await runWrite(deps, contextWith(), work)).toEqual({ payment: { id: 'p2' } });
    expect(calls).toBe(2);
    expect(context.idempotency.all()).toHaveLength(1);
    expect(context.idempotency.all()[0]?.expiresAt).toEqual(
      new Date(context.clock.now().getTime() + IDEMPOTENCY_TTL_MS),
    );
  });

  it('scopes records by user, route and key', async () => {
    const { context, deps } = createDeps();
    let calls = 0;
    const work = async () => {
      calls += 1;
      return { statusCode: 200, body: { call: calls } };
    };

    await runWrite(deps, contextWith(), work);
    await runWrite(deps, contextWith({ userId: 'user-2' }), work);
    await runWrite(deps, contextWith({ route: 'POST /api/v1/circles/c1/payouts' }), work);
    await runWrite(deps, contextWith({ key: 'key-2' }), work);

    expect(calls).toBe(4);
    expect(context.idempotency.all()).toHaveLength(4);
  });

  it('does not store a record when the work fails, so a retry can succeed', async () => {
    const { context, deps } = createDeps();

    await expect(
      runWrite(deps, contextWith(), async () => {
        throw new Error('business failure');
      }),
    ).rejects.toThrow('business failure');
    expect(context.idempotency.all()).toEqual([]);

    const result = await runWrite(deps, contextWith(), async () => ({
      statusCode: 201,
      body: { ok: true },
    }));
    expect(result).toEqual({ ok: true });
    expect(context.idempotency.all()).toHaveLength(1);
  });

  it('rejects malformed stored responses', async () => {
    const { context, deps } = createDeps();
    await context.idempotency.save({
      userId: 'user-1',
      route: contextWith().route,
      key: 'key-1',
      requestHash: 'hash-1',
      response: { body: {} },
      expiresAt: new Date(NOW.getTime() + IDEMPOTENCY_TTL_MS),
    });

    await expectAppError(
      runWrite(deps, contextWith(), async () => ({ statusCode: 200, body: {} })),
      { statusCode: 500, code: 'INTERNAL_ERROR' },
    );
  });
});
