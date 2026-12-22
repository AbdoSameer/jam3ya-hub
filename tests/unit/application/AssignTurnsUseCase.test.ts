import { describe, expect, it } from 'vitest';

import { AssignTurnsUseCase } from '../../../src/application/use-cases/turns/AssignTurnsUseCase';
import { CreateCircleUseCase } from '../../../src/application/use-cases/circles/CreateCircleUseCase';
import { createCircleScenario } from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('AssignTurnsUseCase', () => {
  it('assigns turn orders from the membership order and allows multiple shares per member', async () => {
    const scenario = await createCircleScenario({ activate: false });
    const previousTurnIds = [...scenario.turnIds];

    const result = await new AssignTurnsUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      membershipIds: [
        scenario.memberBMembershipId,
        scenario.memberAMembershipId,
        scenario.memberBMembershipId,
      ],
    });

    expect(
      result.turns.map((turn) => ({
        turnOrder: turn.turnOrder,
        membershipId: turn.membershipId,
        circleId: turn.circleId,
      })),
    ).toEqual([
      { turnOrder: 1, membershipId: scenario.memberBMembershipId, circleId: scenario.circleId },
      { turnOrder: 2, membershipId: scenario.memberAMembershipId, circleId: scenario.circleId },
      { turnOrder: 3, membershipId: scenario.memberBMembershipId, circleId: scenario.circleId },
    ]);

    const persisted = await scenario.turns.findByCircleId(scenario.circleId);
    expect(persisted.map((turn) => turn.id)).toEqual(result.turns.map((turn) => turn.id));
    expect(persisted.map((turn) => turn.turnOrder)).toEqual([1, 2, 3]);
    for (const oldTurnId of previousTurnIds) {
      await expect(
        scenario.turns.findByIdForCircle(oldTurnId, scenario.circleId),
      ).resolves.toBeNull();
    }
  });

  it('clears turns when given an empty list', async () => {
    const scenario = await createCircleScenario({ activate: false });

    const result = await new AssignTurnsUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      membershipIds: [],
    });

    expect(result.turns).toEqual([]);
    await expect(scenario.turns.findByCircleId(scenario.circleId)).resolves.toEqual([]);
  });

  it('rejects memberships that do not belong to the circle without replacing existing turns', async () => {
    const scenario = await createCircleScenario({ activate: false });
    const otherCircle = await new CreateCircleUseCase(scenario).execute({
      actorId: 'user-other-organizer',
      name: 'Other circle',
      contributionAmount: 10000,
      frequency: 'weekly',
      startDate: new Date('2026-02-01T12:00:00.000Z'),
    });

    for (const invalidMembershipId of ['missing-membership', otherCircle.membership.id]) {
      await expectAppError(
        new AssignTurnsUseCase(scenario).execute({
          actorId: scenario.organizerId,
          circleId: scenario.circleId,
          membershipIds: [scenario.organizerMembershipId, invalidMembershipId],
        }),
        {
          statusCode: 422,
          code: 'UNPROCESSABLE_ENTITY',
          message: 'Every turn must reference a membership of this circle',
        },
      );
    }

    const persisted = await scenario.turns.findByCircleId(scenario.circleId);
    expect(persisted.map((turn) => turn.id)).toEqual(scenario.turnIds);
  });

  it('rejects a non-array membership list', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new AssignTurnsUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        membershipIds: 'not-an-array' as unknown as string[],
      }),
      { statusCode: 400, code: 'BAD_REQUEST', message: 'Membership ids must be an array' },
    );
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new AssignTurnsUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
        membershipIds: [scenario.memberAMembershipId],
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new AssignTurnsUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
        membershipIds: [scenario.memberAMembershipId],
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new AssignTurnsUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
        membershipIds: [scenario.memberAMembershipId],
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });

  it('does not allow changes after activation', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new AssignTurnsUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        membershipIds: [scenario.organizerMembershipId],
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Turns can only be assigned while the circle is in draft',
      },
    );

    const persisted = await scenario.turns.findByCircleId(scenario.circleId);
    expect(persisted.map((turn) => turn.id)).toEqual(scenario.turnIds);
  });
});
