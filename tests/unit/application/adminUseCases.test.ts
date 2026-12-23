import { describe, expect, it } from 'vitest';

import type {
  DeadLetterEntry,
  DeadLetterHandler,
  DeadLetterReplayResult,
} from '../../../src/application/ports/DeadLetterHandler';
import { ListDeadLettersUseCase } from '../../../src/application/use-cases/admin/ListDeadLettersUseCase';
import { ReplayDeadLetterUseCase } from '../../../src/application/use-cases/admin/ReplayDeadLetterUseCase';
import { expectAppError } from '../../helpers/assertions';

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
