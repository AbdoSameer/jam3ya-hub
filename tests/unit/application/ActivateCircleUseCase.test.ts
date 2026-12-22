import { describe, expect, it } from 'vitest';

import { ActivateCircleUseCase } from '../../../src/application/use-cases/circles/ActivateCircleUseCase';
import { AssignTurnsUseCase } from '../../../src/application/use-cases/turns/AssignTurnsUseCase';
import { createCircleScenario } from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('ActivateCircleUseCase', () => {
  it('activates a draft circle with contiguous turns and starts cycle 1', async () => {
    const scenario = await createCircleScenario({ activate: false });
    scenario.clock.advance(60_000);

    const result = await new ActivateCircleUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
    });

    expect(result.circle).toMatchObject({
      id: scenario.circleId,
      status: 'active',
      currentCycle: 1,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:01:00.000Z',
    });
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'active',
      currentCycle: 1,
    });
  });

  it('rejects activation without turns', async () => {
    const scenario = await createCircleScenario({ activate: false });
    await new AssignTurnsUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      membershipIds: [],
    });

    await expectAppError(
      new ActivateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      {
        statusCode: 422,
        code: 'UNPROCESSABLE_ENTITY',
        message: 'A circle needs at least one turn before activation',
      },
    );
    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'draft',
      currentCycle: 0,
    });
  });

  it('rejects turn orders with gaps or duplicates', async () => {
    const scenario = await createCircleScenario({ activate: false });
    const createdAt = new Date('2026-01-01T10:00:00.000Z');

    for (const orders of [
      [1, 3],
      [1, 1, 2],
      [2, 3],
    ]) {
      await scenario.turns.replaceForCircle(
        scenario.circleId,
        orders.map((turnOrder, index) => ({
          id: `turn-${orders.length}-${index}-${turnOrder}`,
          circleId: scenario.circleId,
          membershipId: scenario.memberAMembershipId,
          turnOrder,
          createdAt,
        })),
      );

      await expectAppError(
        new ActivateCircleUseCase(scenario).execute({
          actorId: scenario.organizerId,
          circleId: scenario.circleId,
        }),
        {
          statusCode: 422,
          code: 'UNPROCESSABLE_ENTITY',
          message: 'Turn orders must be contiguous from 1 to the number of turns',
        },
      );
    }

    await expect(scenario.circles.findById(scenario.circleId)).resolves.toMatchObject({
      status: 'draft',
      currentCycle: 0,
    });
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new ActivateCircleUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new ActivateCircleUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new ActivateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });

  it('rejects activating a circle that is not draft', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new ActivateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      { statusCode: 409, code: 'CONFLICT', message: 'Only draft circles can be activated' },
    );
  });
});
