import { describe, expect, it } from 'vitest';

import { GetCurrentTurnUseCase } from '../../../src/application/use-cases/circles/GetCurrentTurnUseCase';
import { MEMBER_A_ID, MEMBER_B_ID, createCircleScenario } from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('GetCurrentTurnUseCase', () => {
  it('returns the current turn and its Cairo due date to any member', async () => {
    const scenario = await createCircleScenario({ activate: true });

    const result = await new GetCurrentTurnUseCase(scenario).execute({
      actorId: scenario.memberBId,
      circleId: scenario.circleId,
    });

    expect(result).toEqual({
      circleId: scenario.circleId,
      cycleNumber: 1,
      totalCycles: 3,
      dueDate: '2026-03-10T16:00:00.000Z',
      turn: {
        id: scenario.turnIds[0],
        circleId: scenario.circleId,
        membershipId: scenario.memberAMembershipId,
        turnOrder: 1,
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      membership: {
        id: scenario.memberAMembershipId,
        circleId: scenario.circleId,
        userId: MEMBER_A_ID,
        role: 'member',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
    });
  });

  it('returns the next turn and due date for the current cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, currentCycle: 2 });
    const getCurrentTurn = new GetCurrentTurnUseCase(scenario);

    const result = await getCurrentTurn.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    expect(result).toMatchObject({
      cycleNumber: 2,
      dueDate: '2026-04-10T16:00:00.000Z',
      turn: { id: scenario.turnIds[1], turnOrder: 2 },
      membership: { userId: MEMBER_B_ID },
    });
  });

  it('uses the Cairo DST offset for later cycles', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, currentCycle: 3 });

    const result = await new GetCurrentTurnUseCase(scenario).execute({
      actorId: scenario.memberBId,
      circleId: scenario.circleId,
    });

    expect(result).toMatchObject({
      cycleNumber: 3,
      dueDate: '2026-05-10T15:00:00.000Z',
      turn: { id: scenario.turnIds[2], turnOrder: 3 },
      membership: { userId: MEMBER_A_ID },
    });
  });

  it('rejects draft and completed circles', async () => {
    const draftScenario = await createCircleScenario({ activate: false });
    await expectAppError(
      new GetCurrentTurnUseCase(draftScenario).execute({
        actorId: draftScenario.organizerId,
        circleId: draftScenario.circleId,
      }),
      { statusCode: 409, code: 'CONFLICT', message: 'Circle is not active' },
    );

    const completedScenario = await createCircleScenario({ activate: true });
    const circle = await completedScenario.circles.findById(completedScenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await completedScenario.circles.save({ ...circle, status: 'completed' });
    await expectAppError(
      new GetCurrentTurnUseCase(completedScenario).execute({
        actorId: completedScenario.organizerId,
        circleId: completedScenario.circleId,
      }),
      { statusCode: 409, code: 'CONFLICT', message: 'Circle is not active' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new GetCurrentTurnUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new GetCurrentTurnUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: 'missing-circle',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });

  it('reports a missing current turn as an internal error', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, currentCycle: 4 });

    await expectAppError(
      new GetCurrentTurnUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Current turn is missing' },
    );
  });
});
