import request from 'supertest';

import type { HttpTestApi } from './httpApi';
import { TEST_PASSWORD } from './httpApi';

export const HTTP_CONTRIBUTION_PIASTERS = 15_000;
export const HTTP_START_DATE = '2026-03-10T16:00:00.000Z';

export interface HttpCircleScenarioOptions {
  prefix: string;
  activate?: boolean;
}

export interface HttpCircleScenario {
  organizer: { userId: string; email: string; accessToken: string };
  memberA: { userId: string; email: string; accessToken: string };
  memberB: { userId: string; email: string; accessToken: string };
  circleId: string;
  organizerMembershipId: string;
  memberAMembershipId: string;
  memberBMembershipId: string;
  turnIds: string[];
  status: string;
}

/**
 * Creates a circle over the real HTTP API with three shares in payout order:
 * member A, member B, member A again. Emails are prefixed so multiple
 * scenarios can coexist in one database.
 */
export async function createHttpCircleScenario(
  api: HttpTestApi,
  options: HttpCircleScenarioOptions,
): Promise<HttpCircleScenario> {
  const organizerEmail = `${options.prefix}-organizer@example.test`;
  const memberAEmail = `${options.prefix}-member-a@example.test`;
  const memberBEmail = `${options.prefix}-member-b@example.test`;

  const organizer = await api.signUp({ email: organizerEmail });
  const memberA = await api.signUp({ email: memberAEmail });
  const memberB = await api.signUp({ email: memberBEmail });

  const created = await request(api.app)
    .post('/api/v1/circles')
    .set('Authorization', `Bearer ${organizer.accessToken}`)
    .send({
      name: `Circle ${options.prefix}`,
      contributionAmount: HTTP_CONTRIBUTION_PIASTERS,
      frequency: 'monthly',
      startDate: HTTP_START_DATE,
    });
  if (created.status !== 201) {
    throw new Error(`Create circle failed with ${created.status}: ${JSON.stringify(created.body)}`);
  }
  const circleId = created.body.circle.id as string;
  const organizerMembershipId = created.body.membership.id as string;

  const addMember = async (userId: string, token: string) => {
    const response = await request(api.app)
      .post(`/api/v1/circles/${circleId}/members`)
      .set('Authorization', `Bearer ${token}`)
      .send({ userId });
    if (response.status !== 201) {
      throw new Error(
        `Add member failed with ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }
    return response.body.membership.id as string;
  };
  const memberAMembershipId = await addMember(memberA.userId, organizer.accessToken);
  const memberBMembershipId = await addMember(memberB.userId, organizer.accessToken);

  const assigned = await request(api.app)
    .put(`/api/v1/circles/${circleId}/turns`)
    .set('Authorization', `Bearer ${organizer.accessToken}`)
    .send({
      membershipIds: [memberAMembershipId, memberBMembershipId, memberAMembershipId],
    });
  if (assigned.status !== 200) {
    throw new Error(
      `Assign turns failed with ${assigned.status}: ${JSON.stringify(assigned.body)}`,
    );
  }
  const turnIds = (assigned.body.turns as Array<{ id: string }>).map((turn) => turn.id);

  let status = created.body.circle.status as string;
  if (options.activate !== false) {
    const activated = await request(api.app)
      .post(`/api/v1/circles/${circleId}/activate`)
      .set('Authorization', `Bearer ${organizer.accessToken}`);
    if (activated.status !== 200) {
      throw new Error(
        `Activate circle failed with ${activated.status}: ${JSON.stringify(activated.body)}`,
      );
    }
    status = activated.body.circle.status as string;
  }

  return {
    organizer: { ...organizer, email: organizerEmail, userId: organizer.userId },
    memberA: { ...memberA, email: memberAEmail, userId: memberA.userId },
    memberB: { ...memberB, email: memberBEmail, userId: memberB.userId },
    circleId,
    organizerMembershipId,
    memberAMembershipId,
    memberBMembershipId,
    turnIds,
    status,
  };
}

export async function recordHttpPayment(
  api: HttpTestApi,
  scenario: HttpCircleScenario,
  input: {
    payerTurnId: string;
    cycleNumber?: number;
    amount?: number;
    idempotencyKey?: string;
    token?: string;
  },
): Promise<request.Response> {
  return request(api.app)
    .post(`/api/v1/circles/${scenario.circleId}/payments`)
    .set('Authorization', `Bearer ${input.token ?? scenario.organizer.accessToken}`)
    .set('Idempotency-Key', input.idempotencyKey ?? `pay-${input.payerTurnId}`)
    .send({
      payerTurnId: input.payerTurnId,
      cycleNumber: input.cycleNumber ?? 1,
      amount: input.amount ?? HTTP_CONTRIBUTION_PIASTERS,
    });
}

export async function recordAllHttpPayments(
  api: HttpTestApi,
  scenario: HttpCircleScenario,
  cycleNumber: number,
): Promise<void> {
  for (const [index, turnId] of scenario.turnIds.entries()) {
    const response = await recordHttpPayment(api, scenario, {
      payerTurnId: turnId,
      cycleNumber,
      idempotencyKey: `pay-${cycleNumber}-${index}`,
    });
    if (response.status !== 201) {
      throw new Error(
        `Record payment failed with ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }
  }
}

export { TEST_PASSWORD };
