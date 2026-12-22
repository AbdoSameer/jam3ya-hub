import { describe, expect, it } from 'vitest';

import { CloseCycleUseCase } from '../../../src/application/use-cases/circles/CloseCycleUseCase';
import { GetCurrentTurnUseCase } from '../../../src/application/use-cases/circles/GetCurrentTurnUseCase';
import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import { RecordPaymentUseCase } from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../src/application/use-cases/payments/VoidPaymentUseCase';
import {
  CONTRIBUTION_PIASTERS,
  MEMBER_A_ID,
  MEMBER_B_ID,
  createCircleScenario,
  recordAllPayments,
} from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('Circle lifecycle', () => {
  it('runs three cycles for three shares, closes them and completes the circle', async () => {
    const scenario = await createCircleScenario({ activate: true });
    const getCurrentTurn = new GetCurrentTurnUseCase(scenario);
    const recordPayment = new RecordPaymentUseCase(scenario);
    const voidPayment = new VoidPaymentUseCase(scenario);
    const recordPayout = new RecordPayoutUseCase(scenario);
    const closeCycle = new CloseCycleUseCase(scenario);
    const [turnOne, turnTwo, turnThree] = scenario.turnIds as [string, string, string];

    const pay = (payerTurnId: string, cycleNumber: number, amount = CONTRIBUTION_PIASTERS) =>
      recordPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        payerTurnId,
        cycleNumber,
        amount,
      });
    const recordPayoutForOrganizer = () =>
      recordPayout.execute({ actorId: scenario.organizerId, circleId: scenario.circleId });
    const closeAsOrganizer = () =>
      closeCycle.execute({ actorId: scenario.organizerId, circleId: scenario.circleId });

    const firstTurn = await getCurrentTurn.execute({
      actorId: scenario.memberBId,
      circleId: scenario.circleId,
    });
    expect(firstTurn).toMatchObject({
      cycleNumber: 1,
      totalCycles: 3,
      dueDate: '2026-03-10T16:00:00.000Z',
      turn: { id: turnOne, turnOrder: 1 },
      membership: { userId: MEMBER_A_ID },
    });
    await expectAppError(closeAsOrganizer(), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Cycle cannot close until every share has a confirmed payment',
    });

    const firstPayment = await pay(turnOne, 1);
    await expectAppError(pay(turnTwo, 1, CONTRIBUTION_PIASTERS + 100), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Payment amount must equal the circle contribution amount',
    });
    const secondPayment = await pay(turnTwo, 1);
    await expectAppError(pay(turnOne, 1), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'A confirmed payment already exists for this turn and cycle',
    });
    const voided = await voidPayment.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      paymentId: secondPayment.payment.id,
      reason: '  Wrong transfer  ',
    });
    expect(voided.payment).toMatchObject({ status: 'voided', voidReason: 'Wrong transfer' });
    await pay(turnTwo, 1);
    await pay(turnThree, 1);

    await expectAppError(closeAsOrganizer(), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Cycle cannot close until the payout is recorded',
    });
    const firstPayout = await recordPayoutForOrganizer();
    expect(firstPayout.payout).toMatchObject({
      cycleNumber: 1,
      recipientTurnId: turnOne,
      amount: 45000,
    });
    await expectAppError(recordPayoutForOrganizer(), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'A payout has already been recorded for this cycle',
    });

    scenario.clock.advance(60_000);
    const closedFirst = await closeAsOrganizer();
    expect(closedFirst).toMatchObject({
      closedCycleNumber: 1,
      circle: { status: 'active', currentCycle: 2 },
    });
    await expectAppError(
      voidPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: firstPayment.payment.id,
        reason: 'Too late',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments from a closed cycle cannot be voided',
      },
    );

    const secondTurn = await getCurrentTurn.execute({
      actorId: scenario.memberAId,
      circleId: scenario.circleId,
    });
    expect(secondTurn).toMatchObject({
      cycleNumber: 2,
      dueDate: '2026-04-10T16:00:00.000Z',
      turn: { id: turnTwo, turnOrder: 2 },
      membership: { userId: MEMBER_B_ID },
    });

    const secondPayout = await recordPayoutForOrganizer();
    expect(secondPayout.payout).toMatchObject({
      cycleNumber: 2,
      recipientTurnId: turnTwo,
      amount: 45000,
    });
    await recordAllPayments(scenario, 2);
    const closedSecond = await closeAsOrganizer();
    expect(closedSecond).toMatchObject({
      closedCycleNumber: 2,
      circle: { status: 'active', currentCycle: 3 },
    });

    const thirdTurn = await getCurrentTurn.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });
    expect(thirdTurn).toMatchObject({
      cycleNumber: 3,
      dueDate: '2026-05-10T15:00:00.000Z',
      turn: { id: turnThree, turnOrder: 3 },
      membership: { userId: MEMBER_A_ID },
    });

    await recordAllPayments(scenario, 3);
    const thirdPayout = await recordPayoutForOrganizer();
    expect(thirdPayout.payout).toMatchObject({
      cycleNumber: 3,
      recipientTurnId: turnThree,
      amount: 45000,
    });
    const closedThird = await closeAsOrganizer();
    expect(closedThird).toMatchObject({
      closedCycleNumber: 3,
      circle: { status: 'completed', currentCycle: 3 },
    });

    await expectAppError(
      getCurrentTurn.execute({ actorId: scenario.organizerId, circleId: scenario.circleId }),
      { statusCode: 409, code: 'CONFLICT', message: 'Circle is not active' },
    );
    await expectAppError(pay(turnOne, 3), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Payments can only be recorded for an active circle',
    });
    await expectAppError(recordPayoutForOrganizer(), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Payouts can only be recorded for an active circle',
    });
    await expectAppError(closeAsOrganizer(), {
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Only active circles can close a cycle',
    });
    await expectAppError(
      voidPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        paymentId: firstPayment.payment.id,
        reason: 'Too late',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments can only be voided while the circle is active',
      },
    );

    const payments = scenario.payments.all();
    expect(payments).toHaveLength(10);
    expect(payments.filter((payment) => payment.status === 'confirmed')).toHaveLength(9);
    expect(payments.filter((payment) => payment.status === 'voided')).toHaveLength(1);
    expect(scenario.payouts.all().map((payout) => payout.amount.piasters)).toEqual([
      45000, 45000, 45000,
    ]);
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'completed',
      currentCycle: 3,
    });
  });
});
