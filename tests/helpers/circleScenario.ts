import type { PaymentDto } from '../../src/application/dto/paymentDto';
import { ActivateCircleUseCase } from '../../src/application/use-cases/circles/ActivateCircleUseCase';
import { CreateCircleUseCase } from '../../src/application/use-cases/circles/CreateCircleUseCase';
import { AddMemberUseCase } from '../../src/application/use-cases/memberships/AddMemberUseCase';
import { RecordPaymentUseCase } from '../../src/application/use-cases/payments/RecordPaymentUseCase';
import { AssignTurnsUseCase } from '../../src/application/use-cases/turns/AssignTurnsUseCase';
import { createTestContext, makeUser, type TestContext } from './inMemoryRepositories';

export const CONTRIBUTION_PIASTERS = 15000;
export const START_DATE = new Date('2026-03-10T16:00:00.000Z');
export const ORGANIZER_ID = 'user-organizer';
export const MEMBER_A_ID = 'user-member-a';
export const MEMBER_B_ID = 'user-member-b';

export interface CircleScenario extends TestContext {
  organizerId: string;
  memberAId: string;
  memberBId: string;
  circleId: string;
  organizerMembershipId: string;
  memberAMembershipId: string;
  memberBMembershipId: string;
  turnIds: string[];
}

export interface ScenarioOptions {
  activate?: boolean;
}

/**
 * Builds a circle with three turns in payout order: member A, member B,
 * member A again (member A holds two shares).
 */
export async function createCircleScenario(options: ScenarioOptions = {}): Promise<CircleScenario> {
  const context = createTestContext();
  context.users.add(makeUser(ORGANIZER_ID));
  context.users.add(makeUser(MEMBER_A_ID));
  context.users.add(makeUser(MEMBER_B_ID));

  const created = await new CreateCircleUseCase(context).execute({
    actorId: ORGANIZER_ID,
    name: 'Family circle',
    contributionAmount: CONTRIBUTION_PIASTERS,
    frequency: 'monthly',
    startDate: START_DATE,
  });
  const circleId = created.circle.id;

  const memberA = await new AddMemberUseCase(context).execute({
    actorId: ORGANIZER_ID,
    circleId,
    userId: MEMBER_A_ID,
  });
  const memberB = await new AddMemberUseCase(context).execute({
    actorId: ORGANIZER_ID,
    circleId,
    userId: MEMBER_B_ID,
  });
  const assigned = await new AssignTurnsUseCase(context).execute({
    actorId: ORGANIZER_ID,
    circleId,
    membershipIds: [memberA.membership.id, memberB.membership.id, memberA.membership.id],
  });

  if (options.activate !== false) {
    await new ActivateCircleUseCase(context).execute({ actorId: ORGANIZER_ID, circleId });
  }

  return {
    ...context,
    organizerId: ORGANIZER_ID,
    memberAId: MEMBER_A_ID,
    memberBId: MEMBER_B_ID,
    circleId,
    organizerMembershipId: created.membership.id,
    memberAMembershipId: memberA.membership.id,
    memberBMembershipId: memberB.membership.id,
    turnIds: assigned.turns.map((turn) => turn.id),
  };
}

export async function recordAllPayments(
  scenario: CircleScenario,
  cycleNumber: number,
): Promise<PaymentDto[]> {
  const recordPayment = new RecordPaymentUseCase(scenario);
  const payments: PaymentDto[] = [];
  for (const payerTurnId of scenario.turnIds) {
    const result = await recordPayment.execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      payerTurnId,
      cycleNumber,
      amount: CONTRIBUTION_PIASTERS,
    });
    payments.push(result.payment);
  }
  return payments;
}
