import { describe, expect, it } from 'vitest';

import {
  RecordPaymentUseCase,
  type RecordPaymentInput,
} from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../src/application/use-cases/payments/VoidPaymentUseCase';
import {
  CONTRIBUTION_PIASTERS,
  createCircleScenario,
  type CircleScenario,
} from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

function recordPayment(
  scenario: CircleScenario,
  overrides: Partial<RecordPaymentInput> = {},
): ReturnType<RecordPaymentUseCase['execute']> {
  return new RecordPaymentUseCase(scenario).execute({
    actorId: scenario.organizerId,
    circleId: scenario.circleId,
    payerTurnId: scenario.turnIds[0]!,
    cycleNumber: 1,
    amount: CONTRIBUTION_PIASTERS,
    ...overrides,
  });
}

describe('RecordPaymentUseCase', () => {
  it('records a confirmed payment for the current cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });

    const result = await recordPayment(scenario);

    expect(result.payment).toEqual({
      id: 'id-8',
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[0],
      cycleNumber: 1,
      amount: CONTRIBUTION_PIASTERS,
      status: 'confirmed',
      recordedBy: scenario.organizerId,
      recordedAt: '2026-01-01T10:00:00.000Z',
      voidedBy: null,
      voidedAt: null,
      voidReason: null,
    });
    const stored = await scenario.payments.findConfirmed(
      scenario.circleId,
      scenario.turnIds[0]!,
      1,
    );
    expect(stored?.amount.piasters).toBe(CONTRIBUTION_PIASTERS);
  });

  it('tracks payments per turn when a member holds two shares', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const shareOne = scenario.turnIds[0]!;
    const shareTwo = scenario.turnIds[2]!;

    const first = await recordPayment(scenario, { payerTurnId: shareOne });
    const second = await recordPayment(scenario, { payerTurnId: shareTwo });

    expect(first.payment.payerTurnId).toBe(shareOne);
    expect(second.payment.payerTurnId).toBe(shareTwo);
    await expectAppError(recordPayment(scenario, { payerTurnId: shareOne }), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'A confirmed payment already exists for this turn and cycle',
    });
    expect(scenario.payments.all()).toHaveLength(2);
  });

  it('rejects a payment amount that differs from the contribution', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(recordPayment(scenario, { amount: CONTRIBUTION_PIASTERS + 1 }), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Payment amount must equal the circle contribution amount',
    });
    expect(scenario.payments.all()).toHaveLength(0);
  });

  it.each([0, -100, 100.5, Number.NaN])('rejects invalid payment amount %s', async (amount) => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(recordPayment(scenario, { amount }), {
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Amount must be a positive integer in piasters',
    });
    expect(scenario.payments.all()).toHaveLength(0);
  });

  it.each([0, 2, 1.5])('rejects payment for cycle number %s', async (cycleNumber) => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(recordPayment(scenario, { cycleNumber }), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Payments can only be recorded for the current cycle',
    });
    expect(scenario.payments.all()).toHaveLength(0);
  });

  it('rejects unknown turns and turns from another circle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    await scenario.turns.replaceForCircle('other-circle', [
      {
        id: 'other-turn',
        circleId: 'other-circle',
        membershipId: 'other-membership',
        turnOrder: 1,
        createdAt: new Date('2026-01-01T10:00:00.000Z'),
      },
    ]);

    for (const payerTurnId of ['missing-turn', 'other-turn']) {
      await expectAppError(recordPayment(scenario, { payerTurnId }), {
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Turn not found',
      });
    }
    expect(scenario.payments.all()).toHaveLength(0);
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(recordPayment(scenario, { actorId: scenario.memberAId }), {
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(recordPayment(scenario, { actorId: 'user-outsider' }), {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Circle not found',
    });
    await expectAppError(recordPayment(scenario, { circleId: 'missing-circle' }), {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Circle not found',
    });
  });

  it('rejects draft and completed circles', async () => {
    const draftScenario = await createCircleScenario({ activate: false });
    await expectAppError(recordPayment(draftScenario, { circleId: draftScenario.circleId }), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Payments can only be recorded for an active circle',
    });

    const completedScenario = await createCircleScenario({ activate: true });
    const circle = await completedScenario.circles.findById(completedScenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await completedScenario.circles.save({ ...circle, status: 'completed' });
    await expectAppError(recordPayment(completedScenario), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Payments can only be recorded for an active circle',
    });
  });

  it('allows recording a new payment after the previous one was voided', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const first = await recordPayment(scenario);

    await new VoidPaymentUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      paymentId: first.payment.id,
      reason: 'Recorded for the wrong turn',
    });
    const second = await recordPayment(scenario);

    expect(second.payment.id).not.toBe(first.payment.id);
    expect(second.payment.status).toBe('confirmed');
    const stored = scenario.payments.all();
    expect(stored).toHaveLength(2);
    expect(stored.map((payment) => payment.status).sort()).toEqual(['confirmed', 'voided']);
    await expect(
      scenario.payments.findConfirmed(scenario.circleId, scenario.turnIds[0]!, 1),
    ).resolves.toMatchObject({ id: second.payment.id });
  });
});
