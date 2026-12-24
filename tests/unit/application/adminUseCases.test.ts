import { describe, expect, it } from 'vitest';

import type {
  DeadLetterEntry,
  DeadLetterHandler,
  DeadLetterReplayResult,
} from '../../../src/application/ports/DeadLetterHandler';
import { ListDeadLettersUseCase } from '../../../src/application/use-cases/admin/ListDeadLettersUseCase';
import { PromoteAdminUseCase } from '../../../src/application/use-cases/admin/PromoteAdminUseCase';
import { ReplayDeadLetterUseCase } from '../../../src/application/use-cases/admin/ReplayDeadLetterUseCase';
import { expectAppError } from '../../helpers/assertions';
import { createTestContext, makeUser } from '../../helpers/inMemoryRepositories';

const ENTRY: DeadLetterEntry = {
  id: 'dlq-domain-events-job-1',
  name: 'deliver-domain-event',
  originalQueue: 'domain-events',
  originalJobId: 'job-1',
  data: { eventId: 'event-1' },
  attemptsMade: 5,
  failedReason: 'forced failure',
  failedAt: '2026-01-01T10:05:00.000Z',
  replayedAt: null,
};

class FakeDeadLetterHandler implements DeadLetterHandler {
  readonly replayCalls: Array<{ dlqJobId: string; actorId: string }> = [];
  replayResult: DeadLetterReplayResult = {
    replayed: true,
    alreadyReplayed: false,
    dlqJobId: ENTRY.id,
    replayJobId: `replay-${ENTRY.id}`,
  };

  async list(): Promise<DeadLetterEntry[]> {
    return [ENTRY];
  }

  async replay(dlqJobId: string, actorId: string): Promise<DeadLetterReplayResult> {
    this.replayCalls.push({ dlqJobId, actorId });
    return this.replayResult;
  }
}

describe('ListDeadLettersUseCase', () => {
  it('returns dead letters for a platform admin', async () => {
    const handler = new FakeDeadLetterHandler();
    const useCase = new ListDeadLettersUseCase({ deadLetters: handler });

    await expect(useCase.execute({ actorId: 'admin-1', actorRole: 'admin' })).resolves.toEqual({
      deadLetters: [ENTRY],
    });
  });

  it('rejects non-admin users with 403', async () => {
    const handler = new FakeDeadLetterHandler();
    const useCase = new ListDeadLettersUseCase({ deadLetters: handler });

    await expectAppError(useCase.execute({ actorId: 'user-1', actorRole: 'user' }), {
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Only a platform admin can inspect the dead letter queue',
    });
  });
});

describe('ReplayDeadLetterUseCase', () => {
  it('replays through the handler for a platform admin with the actor id for auditing', async () => {
    const handler = new FakeDeadLetterHandler();
    const useCase = new ReplayDeadLetterUseCase({ deadLetters: handler });

    const result = await useCase.execute({
      actorId: 'admin-1',
      actorRole: 'admin',
      dlqJobId: ENTRY.id,
    });

    expect(result).toEqual(handler.replayResult);
    expect(handler.replayCalls).toEqual([{ dlqJobId: ENTRY.id, actorId: 'admin-1' }]);
  });

  it('rejects non-admin users with 403 and never calls the handler', async () => {
    const handler = new FakeDeadLetterHandler();
    const useCase = new ReplayDeadLetterUseCase({ deadLetters: handler });

    await expectAppError(
      useCase.execute({ actorId: 'user-1', actorRole: 'user', dlqJobId: ENTRY.id }),
      {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only a platform admin can replay dead letter jobs',
      },
    );
    expect(handler.replayCalls).toEqual([]);
  });
});

describe('PromoteAdminUseCase', () => {
  it('promotes an existing registered user without exposing its password hash', async () => {
    const context = createTestContext();
    context.users.add(makeUser('user-1', { email: 'admin@jam3ya.local' }));
    const useCase = new PromoteAdminUseCase({ users: context.users, clock: context.clock });

    const result = await useCase.execute({ email: '  ADMIN@jam3ya.local ' });

    expect(result).toEqual({
      user: { id: 'user-1', email: 'admin@jam3ya.local', platformRole: 'admin' },
      changed: true,
    });
    const stored = await context.users.findById('user-1');
    expect(stored).toMatchObject({
      id: 'user-1',
      email: 'admin@jam3ya.local',
      passwordHash: 'stored-hash',
      platformRole: 'admin',
      createdAt: new Date('2025-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T10:00:00.000Z'),
    });
    expect(JSON.stringify(result)).not.toMatch(/password|stored-hash/i);
  });

  it('is idempotent for an existing platform admin', async () => {
    const context = createTestContext();
    context.users.add(makeUser('admin-1', { email: 'admin@jam3ya.local', platformRole: 'admin' }));
    const useCase = new PromoteAdminUseCase({ users: context.users, clock: context.clock });

    const result = await useCase.execute({ email: 'admin@jam3ya.local' });

    expect(result).toEqual({
      user: { id: 'admin-1', email: 'admin@jam3ya.local', platformRole: 'admin' },
      changed: false,
    });
    expect((await context.users.findById('admin-1'))?.updatedAt).toEqual(
      new Date('2025-12-01T00:00:00.000Z'),
    );
  });

  it('never creates missing users and rejects invalid email input', async () => {
    const context = createTestContext();
    const useCase = new PromoteAdminUseCase({ users: context.users, clock: context.clock });

    await expectAppError(useCase.execute({ email: 'missing@jam3ya.local' }), {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    await expectAppError(useCase.execute({ email: 'not-an-email' }), {
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
    await expect(context.users.findByEmail('missing@jam3ya.local')).resolves.toBeNull();
  });
});
