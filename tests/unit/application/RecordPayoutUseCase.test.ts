import { describe, expect, it } from 'vitest';

import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import { createCircleScenario } from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('RecordPayoutUseCase', () => {
  it('records the pot payout for the current turn before payments are collected', async () => {
    const scenario = await createCircleScenario({ activate: true });

    const result = await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    expect(result.payout).toEqual({
      id: 'id-8',
      circleId: scenario.circleId,
      cycleNumber: 1,
      recipientTurnId: scenario.turnIds[0],
      amount: 45000,
      recordedBy: scenario.organizerId,
      recordedAt: '2026-01-01T10:00:00.000Z',
    });
    await expect(
      scenario.payouts.findByCircleAndCycle(scenario.circleId, 1),
    ).resolves.toMatchObject({ id: 'id-8', amount: expect.anything() });
    const stored = await scenario.payouts.findByCircleAndCycle(scenario.circleId, 1);
    expect(stored?.amount.piasters).toBe(45000);
  });

  it('pays the turn whose turn order matches the current cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, currentCycle: 2 });

    const result = await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    expect(result.payout).toMatchObject({
      cycleNumber: 2,
      recipientTurnId: scenario.turnIds[1],
      amount: 45000,
    });
  });

  it('rejects a second payout for the same cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recordPayout = new RecordPayoutUseCase(scenario);
    await recordPayout.execute({ actorId: scenario.organizerId, circleId: scenario.circleId });

    await expectAppError(
      recordPayout.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'A payout has already been recorded for this cycle',
      },
    );
    expect(scenario.payouts.all()).toHaveLength(1);
  });

  it('rejects draft circles', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payouts can only be recorded for an active circle',
      },
    );
  });

  it('rejects completed circles', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, status: 'completed' });

    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payouts can only be recorded for an active circle',
      },
    );
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.organizerId,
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
    await scenario.circles.save({ ...circle, currentCycle: 2 });
    await scenario.turns.replaceForCircle(scenario.circleId, [
      {
        id: 'only-turn',
        circleId: scenario.circleId,
        membershipId: scenario.memberAMembershipId,
        turnOrder: 1,
        createdAt: new Date('2026-01-01T10:00:00.000Z'),
      },
    ]);

    await expectAppError(
      new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Current turn is missing' },
    );
  });
});
