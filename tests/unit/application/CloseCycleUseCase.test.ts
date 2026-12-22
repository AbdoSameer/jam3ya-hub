import { describe, expect, it } from 'vitest';

import { CloseCycleUseCase } from '../../../src/application/use-cases/circles/CloseCycleUseCase';
import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import { RecordPaymentUseCase } from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../src/application/use-cases/payments/VoidPaymentUseCase';
import {
  CONTRIBUTION_PIASTERS,
  createCircleScenario,
  recordAllPayments,
} from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('CloseCycleUseCase', () => {
  it('closes the cycle when every share is paid and the payout is recorded', async () => {
    const scenario = await createCircleScenario({ activate: true });
    await recordAllPayments(scenario, 1);
    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    scenario.clock.advance(60_000);

    const result = await new CloseCycleUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    expect(result.closedCycleNumber).toBe(1);
    expect(result.circle).toMatchObject({
      id: scenario.circleId,
      status: 'active',
      currentCycle: 2,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:01:00.000Z',
    });
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'active',
      currentCycle: 2,
    });
  });

  it('rejects closing until every share has a confirmed payment', async () => {
    const scenario = await createCircleScenario({ activate: true });
    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    const closeCycle = new CloseCycleUseCase(scenario);
    const recordPayment = new RecordPaymentUseCase(scenario);
    for (const payerTurnId of scenario.turnIds.slice(0, 2)) {
      await recordPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        payerTurnId,
        cycleNumber: 1,
        amount: CONTRIBUTION_PIASTERS,
      });
    }

    await expectAppError(
      closeCycle.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      {
        statusCode: 422,
        code: 'UNPROCESSABLE_ENTITY',
        message: 'Cycle cannot close until every share has a confirmed payment',
      },
    );
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'active',
      currentCycle: 1,
    });

    await recordPayment.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[2]!,
      cycleNumber: 1,
      amount: CONTRIBUTION_PIASTERS,
    });
    const result = await closeCycle.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    expect(result.circle.currentCycle).toBe(2);
  });

  it('does not count voided payments as paid shares', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const payments = await recordAllPayments(scenario, 1);
    await new VoidPaymentUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      paymentId: payments[1]!.id,
      reason: 'Incorrect transfer',
    });
    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    const closeCycle = new CloseCycleUseCase(scenario);

    await expectAppError(
      closeCycle.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      {
        statusCode: 422,
        code: 'UNPROCESSABLE_ENTITY',
        message: 'Cycle cannot close until every share has a confirmed payment',
      },
    );

    await new RecordPaymentUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      payerTurnId: scenario.turnIds[1]!,
      cycleNumber: 1,
      amount: CONTRIBUTION_PIASTERS,
    });
    const result = await closeCycle.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    expect(result.circle.currentCycle).toBe(2);
  });

  it('rejects closing until the payout is recorded', async () => {
    const scenario = await createCircleScenario({ activate: true });
    await recordAllPayments(scenario, 1);
    const closeCycle = new CloseCycleUseCase(scenario);

    await expectAppError(
      closeCycle.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      {
        statusCode: 422,
        code: 'UNPROCESSABLE_ENTITY',
        message: 'Cycle cannot close until the payout is recorded',
      },
    );
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      currentCycle: 1,
    });

    await new RecordPayoutUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    const result = await closeCycle.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    expect(result.circle.currentCycle).toBe(2);
  });

  it('completes the circle after the final cycle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const closeCycle = new CloseCycleUseCase(scenario);

    for (let cycle = 1; cycle <= 3; cycle += 1) {
      expect(scenario.turnIds).toHaveLength(3);
      await recordAllPayments(scenario, cycle);
      await new RecordPayoutUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      });
      const result = await closeCycle.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      });

      expect(result.closedCycleNumber).toBe(cycle);
      if (cycle < 3) {
        expect(result.circle).toMatchObject({ status: 'active', currentCycle: cycle + 1 });
      } else {
        expect(result.circle).toMatchObject({ status: 'completed', currentCycle: 3 });
      }
    }

    await expectAppError(
      closeCycle.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      { statusCode: 409, code: 'CONFLICT', message: 'Only active circles can close a cycle' },
    );
    expect(scenario.payments.all()).toHaveLength(9);
    expect(scenario.payouts.all()).toHaveLength(3);
  });

  it('rejects draft circles', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new CloseCycleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      { statusCode: 409, code: 'CONFLICT', message: 'Only active circles can close a cycle' },
    );
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new CloseCycleUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new CloseCycleUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new CloseCycleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });
});
