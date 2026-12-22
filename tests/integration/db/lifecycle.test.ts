import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ActivateCircleUseCase } from '../../../src/application/use-cases/circles/ActivateCircleUseCase';
import { CloseCycleUseCase } from '../../../src/application/use-cases/circles/CloseCycleUseCase';
import { GetCurrentTurnUseCase } from '../../../src/application/use-cases/circles/GetCurrentTurnUseCase';
import { UpdateCircleUseCase } from '../../../src/application/use-cases/circles/UpdateCircleUseCase';
import { RecordPaymentUseCase } from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../src/application/use-cases/payments/VoidPaymentUseCase';
import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import { PaymentModel } from '../../../src/infrastructure/db/models';
import { expectAppError } from '../../helpers/assertions';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import { createMongoCircleScenario } from '../../helpers/mongoScenario';

describe('MongoDB circle lifecycle', () => {
  let mongo: MongoTestDb;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
  });

  beforeEach(async () => {
    await mongo.clear();
  });

  afterAll(async () => {
    await mongo.stop();
  });

  it('runs three cycles through MongoDB repositories', async () => {
    const scenario = await createMongoCircleScenario({ activate: false });
    const { organizerId, circleId, memberAId, turnIds } = scenario;
    const [turnOne, turnTwo, turnThree] = turnIds as [string, string, string];
    const contribution = 20000;

    const updated = await new UpdateCircleUseCase(scenario).execute({
      actorId: organizerId,
      circleId,
      name: 'Updated family circle',
      contributionAmount: contribution,
      reminderSettings: { enabled: true, daysBeforeDue: 2 },
    });
    expect(updated.circle).toMatchObject({
      name: 'Updated family circle',
      contributionAmount: contribution,
      reminderSettings: { enabled: true, daysBeforeDue: 2 },
      status: 'draft',
    });
    expect((await scenario.circles.findById(circleId))?.contributionAmount.piasters).toBe(
      contribution,
    );

    const activated = await new ActivateCircleUseCase(scenario).execute({
      actorId: organizerId,
      circleId,
    });
    expect(activated.circle).toMatchObject({ status: 'active', currentCycle: 1 });

    const currentTurn = await new GetCurrentTurnUseCase(scenario).execute({
      actorId: memberAId,
      circleId,
    });
    expect(currentTurn).toMatchObject({
      cycleNumber: 1,
      totalCycles: 3,
      dueDate: '2026-03-10T16:00:00.000Z',
      turn: { id: turnOne, turnOrder: 1 },
      membership: { userId: memberAId },
    });

    const recordPayment = new RecordPaymentUseCase(scenario);
    const voidPayment = new VoidPaymentUseCase(scenario);
    const recordPayout = new RecordPayoutUseCase(scenario);
    const closeCycle = new CloseCycleUseCase(scenario);
    const pay = (payerTurnId: string, cycleNumber: number) =>
      recordPayment.execute({
        actorId: organizerId,
        circleId,
        payerTurnId,
        cycleNumber,
        amount: contribution,
      });
    const close = () => closeCycle.execute({ actorId: organizerId, circleId });

    const firstPayment = await pay(turnOne, 1);
    const voided = await voidPayment.execute({
      actorId: organizerId,
      circleId,
      paymentId: firstPayment.payment.id,
      reason: '  Recorded for the wrong turn  ',
    });
    expect(voided.payment).toMatchObject({
      status: 'voided',
      voidedBy: organizerId,
      voidReason: 'Recorded for the wrong turn',
    });
    expect(await scenario.payments.findConfirmed(circleId, turnOne, 1)).toBeNull();

    const replacement = await pay(turnOne, 1);
    expect(replacement.payment.id).not.toBe(firstPayment.payment.id);
    expect(await PaymentModel.countDocuments({ circleId, payerTurnId: turnOne })).toBe(2);

    await expectAppError(close(), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Cycle cannot close until every share has a confirmed payment',
    });
    await pay(turnTwo, 1);
    await pay(turnThree, 1);
    await expectAppError(close(), {
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Cycle cannot close until the payout is recorded',
    });
    const firstPayout = await recordPayout.execute({ actorId: organizerId, circleId });
    expect(firstPayout.payout).toMatchObject({
      cycleNumber: 1,
      recipientTurnId: turnOne,
      amount: contribution * turnIds.length,
    });
    await expectAppError(
      voidPayment.execute({
        actorId: organizerId,
        circleId,
        paymentId: replacement.payment.id,
        reason: 'Attempt after payout',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Payments cannot be voided after the payout is recorded',
      },
    );
    const firstClose = await close();
    expect(firstClose.closedCycleNumber).toBe(1);
    expect(firstClose.circle).toMatchObject({ status: 'active', currentCycle: 2 });

    for (const cycleNumber of [2, 3]) {
      for (const payerTurnId of [turnOne, turnTwo, turnThree]) {
        await pay(payerTurnId, cycleNumber);
      }
      const payout = await recordPayout.execute({ actorId: organizerId, circleId });
      expect(payout.payout).toMatchObject({
        cycleNumber,
        recipientTurnId: turnIds[cycleNumber - 1],
        amount: contribution * turnIds.length,
      });
      const closed = await close();
      expect(closed.closedCycleNumber).toBe(cycleNumber);
      if (cycleNumber < turnIds.length) {
        expect(closed.circle).toMatchObject({ status: 'active', currentCycle: cycleNumber + 1 });
      } else {
        expect(closed.circle).toMatchObject({ status: 'completed', currentCycle: 3 });
      }
    }

    expect(await scenario.circles.findById(circleId)).toMatchObject({
      status: 'completed',
      currentCycle: 3,
    });
    await expectAppError(
      new GetCurrentTurnUseCase(scenario).execute({ actorId: memberAId, circleId }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Circle is not active',
      },
    );
  });
});
