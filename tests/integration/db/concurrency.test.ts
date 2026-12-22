import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AddMemberUseCase } from '../../../src/application/use-cases/memberships/AddMemberUseCase';
import { RecordPaymentUseCase } from '../../../src/application/use-cases/payments/RecordPaymentUseCase';
import { RecordPayoutUseCase } from '../../../src/application/use-cases/payouts/RecordPayoutUseCase';
import { AssignTurnsUseCase } from '../../../src/application/use-cases/turns/AssignTurnsUseCase';
import { ConflictError } from '../../../src/domain/errors/AppError';
import {
  MembershipModel,
  PaymentModel,
  PayoutModel,
  TurnModel,
} from '../../../src/infrastructure/db/models';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';
import {
  MONGO_CONTRIBUTION_PIASTERS,
  createMongoCircleScenario,
  seedUser,
} from '../../helpers/mongoScenario';

function expectOnlyConflicts(results: PromiseSettledResult<unknown>[]): void {
  const rejected = results.filter((result) => result.status === 'rejected');
  for (const result of rejected) {
    expect(result.reason).toBeInstanceOf(ConflictError);
    expect(result.reason).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  }
}

describe('MongoDB concurrency', () => {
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

  it('persists exactly one confirmed payment when duplicate requests run in parallel', async () => {
    const scenario = await createMongoCircleScenario({ activate: true });
    const payerTurnId = scenario.turnIds[0]!;
    const recordPayment = new RecordPaymentUseCase(scenario);
    const calls = Array.from({ length: 4 }, () =>
      recordPayment.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        payerTurnId,
        cycleNumber: 1,
        amount: MONGO_CONTRIBUTION_PIASTERS,
      }),
    );

    const results = await Promise.allSettled(calls);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    expect(fulfilled).toHaveLength(1);
    expectOnlyConflicts(results);
    expect(
      await PaymentModel.countDocuments({
        circleId: scenario.circleId,
        payerTurnId,
        cycleNumber: 1,
      }),
    ).toBe(1);
    const stored = await scenario.payments.findConfirmed(scenario.circleId, payerTurnId, 1);
    expect(stored?.id).toBe(fulfilled[0]?.value.payment.id);
    expect(stored?.amount.piasters).toBe(MONGO_CONTRIBUTION_PIASTERS);
  });

  it('persists exactly one payout when duplicate requests run in parallel', async () => {
    const scenario = await createMongoCircleScenario({ activate: true });
    const recordPayout = new RecordPayoutUseCase(scenario);
    const calls = Array.from({ length: 4 }, () =>
      recordPayout.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
    );

    const results = await Promise.allSettled(calls);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    expect(fulfilled).toHaveLength(1);
    expectOnlyConflicts(results);
    expect(await PayoutModel.countDocuments({ circleId: scenario.circleId, cycleNumber: 1 })).toBe(
      1,
    );
    const stored = await scenario.payouts.findByCircleAndCycle(scenario.circleId, 1);
    expect(stored?.id).toBe(fulfilled[0]?.value.payout.id);
    expect(stored?.amount.piasters).toBe(MONGO_CONTRIBUTION_PIASTERS * scenario.turnIds.length);
  });

  it('persists exactly one membership when duplicate add-member requests run in parallel', async () => {
    const scenario = await createMongoCircleScenario({ activate: false });
    const newUserId = scenario.ids.next();
    await seedUser(newUserId);
    const addMember = new AddMemberUseCase(scenario);
    const calls = Array.from({ length: 4 }, () =>
      addMember.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        userId: newUserId,
      }),
    );

    const results = await Promise.allSettled(calls);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    expect(fulfilled).toHaveLength(1);
    expectOnlyConflicts(results);
    expect(
      await MembershipModel.countDocuments({ circleId: scenario.circleId, userId: newUserId }),
    ).toBe(1);
  });

  it('leaves one coherent set of turns when duplicate assignments run in parallel', async () => {
    const scenario = await createMongoCircleScenario({ activate: false });
    const membershipIds = [
      scenario.organizerMembershipId,
      scenario.memberAMembershipId,
      scenario.memberBMembershipId,
      scenario.memberAMembershipId,
    ];
    const assignTurns = new AssignTurnsUseCase(scenario);
    const calls = Array.from({ length: 3 }, () =>
      assignTurns.execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        membershipIds,
      }),
    );

    const results = await Promise.allSettled(calls);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expectOnlyConflicts(results);

    const stored = await scenario.turns.findByCircleId(scenario.circleId);
    expect(stored).toHaveLength(membershipIds.length);
    expect(stored.map((turn) => turn.turnOrder)).toEqual([1, 2, 3, 4]);
    expect(stored.map((turn) => turn.membershipId)).toEqual(membershipIds);
    expect(await TurnModel.countDocuments({ circleId: scenario.circleId })).toBe(4);

    const storedIds = stored.map((turn) => turn.id).sort();
    const responseIdSets = fulfilled.map((result) =>
      result.value.turns.map((turn) => turn.id).sort(),
    );
    expect(responseIdSets).toContainEqual(storedIds);
    for (const previousTurnId of scenario.turnIds) {
      expect(storedIds).not.toContain(previousTurnId);
    }
  });
});
