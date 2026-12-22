import { describe, expect, it } from 'vitest';

import { CloseCycleUseCase } from '../../../src/application/use-cases/circles/CloseCycleUseCase';
import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import {
  RecordPaymentUseCase,
  type RecordPaymentInput,
} from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../src/application/use-cases/payments/VoidPaymentUseCase';
import { Money } from '../../../src/domain/value-objects/Money';
import {
  CONTRIBUTION_PIASTERS,
  createCircleScenario,
  recordAllPayments,
  type CircleScenario,
} from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

function recordOnePayment(scenario: CircleScenario): ReturnType<RecordPaymentUseCase['execute']> {
  const input: RecordPaymentInput = {
    actorId: scenario.organizerId,
    circleId: scenario.circleId,
    payerTurnId: scenario.turnIds[0]!,
    cycleNumber: 1,
    amount: CONTRIBUTION_PIASTERS,
  };
  return new RecordPaymentUseCase(scenario).execute(input);
}

describe('VoidPaymentUseCase', () => {
  it('voids a confirmed payment with a trimmed reason and keeps the original record', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);
    scenario.clock.advance(5 * 60_000);

    const result = await new VoidPaymentUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      paymentId: recorded.payment.id,
      reason: '  Incorrect transfer  ',
    });

    expect(result.payment).toEqual({
      ...recorded.payment,
      status: 'voided',
      voidedBy: scenario.organizerId,
      voidedAt: '2026-01-01T10:05:00.000Z',
      voidReason: 'Incorrect transfer',
    });
    await expect(
      scenario.payments.findByIdForCircle(recorded.payment.id, scenario.circleId),
    ).resolves.toMatchObject({ status: 'voided', voidReason: 'Incorrect transfer' });
  });

  it.each([
    ['a blank reason', '   ', 'A void reason is required'],
    ['a non-string reason', 42 as unknown as string, 'A void reason is required'],
    [
      'a reason longer than 500 characters',
      'x'.repeat(501),
      'Void reason must be at most 500 characters',
    ],
  ])('rejects %s', async (_label, reason, message) => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason,
      }),
      { statusCode: 400, code: 'BAD_REQUEST', message },
    );

    await expect(
      scenario.payments.findByIdForCircle(recorded.payment.id, scenario.circleId),
    ).resolves.toMatchObject({ status: 'confirmed', voidedBy: null });
  });

  it('rejects voiding an already voided payment', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);
    const voidPayment = new VoidPaymentUseCase(scenario);
    await voidPayment.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      paymentId: recorded.payment.id,
      reason: 'First void',
    });

    await expectAppError(
      voidPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason: 'Second void',
      }),
      { statusCode: 409, code: 'CONFLICT', message: 'Payment is already voided' },
    );
  });

  it('rejects unknown payments and payments from another circle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    await scenario.payments.save({
      id: 'other-payment',
      circleId: 'other-circle',
      payerTurnId: 'other-turn',
      cycleNumber: 1,
      amount: Money.fromPiasters(CONTRIBUTION_PIASTERS),
      status: 'confirmed',
      recordedBy: 'other-organizer',
      recordedAt: new Date('2026-01-01T10:00:00.000Z'),
      voidedBy: null,
      voidedAt: null,
      voidReason: null,
    });

    for (const paymentId of ['missing-payment', 'other-payment']) {
      await expectAppError(
        new VoidPaymentUseCase(scenario).execute({
          actorId: scenario.organizerId,
          circleId: scenario.circleId,
          paymentId,
          reason: 'Incorrect transfer',
        }),
        { statusCode: 404, code: 'NOT_FOUND', message: 'Payment not found' },
      );
    }
    await expect(
      scenario.payments.findByIdForCircle('other-payment', 'other-circle'),
    ).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('rejects voiding a payment from a closed cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const payments = await recordAllPayments(scenario, 1);
    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    await new CloseCycleUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: payments[0]!.id,
        reason: 'Too late',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments from a closed cycle cannot be voided',
      },
    );
    await expect(
      scenario.payments.findByIdForCircle(payments[0]!.id, scenario.circleId),
    ).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('rejects voiding a current-cycle payment after the payout is recorded', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);
    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason: 'Correction',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments cannot be voided after the payout is recorded',
      },
    );
    await expect(
      scenario.payments.findByIdForCircle(recorded.payment.id, scenario.circleId),
    ).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('rejects voiding while the circle is not active', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);
    const circle = await scenario.circles.findById(scenario.circleId);
    if (!circle) {
      throw new Error('Expected the scenario circle to exist');
    }
    await scenario.circles.save({ ...circle, status: 'completed' });

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason: 'Correction',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments can only be voided while the circle is active',
      },
    );
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason: 'Not allowed',
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const recorded = await recordOnePayment(scenario);

    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
        paymentId: recorded.payment.id,
        reason: 'Not allowed',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new VoidPaymentUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
        paymentId: recorded.payment.id,
        reason: 'Not allowed',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });
});
