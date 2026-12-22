import { describe, expect, it } from 'vitest';

import { UpdateCircleUseCase } from '../../../src/application/use-cases/circles/UpdateCircleUseCase';
import { createCircleScenario } from '../../helpers/circleScenario';
import { expectAppError } from '../../helpers/assertions';

describe('UpdateCircleUseCase', () => {
  it('updates editable circle fields while the circle is draft', async () => {
    const scenario = await createCircleScenario({ activate: false });
    scenario.clock.advance(60_000);

    const result = await new UpdateCircleUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      name: '  Updated circle  ',
      contributionAmount: 20000,
      frequency: 'weekly',
      startDate: new Date('2026-02-01T12:00:00.000Z'),
      reminderSettings: { enabled: true, daysBeforeDue: 2 },
    });

    expect(result.circle).toMatchObject({
      id: scenario.circleId,
      name: 'Updated circle',
      contributionAmount: 20000,
      frequency: 'weekly',
      startDate: '2026-02-01T12:00:00.000Z',
      status: 'draft',
      currentCycle: 0,
      reminderSettings: { enabled: true, daysBeforeDue: 2 },
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:01:00.000Z',
    });
    const persisted = await scenario.circles.findById(scenario.circleId);
    expect(persisted).not.toBeNull();
    expect(persisted?.contributionAmount.piasters).toBe(20000);
    expect(persisted?.updatedAt.toISOString()).toBe('2026-01-01T10:01:00.000Z');
  });

  it('keeps fields that were not provided', async () => {
    const scenario = await createCircleScenario({ activate: false });

    const result = await new UpdateCircleUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      name: 'Renamed circle',
    });

    expect(result.circle).toMatchObject({
      name: 'Renamed circle',
      contributionAmount: 15000,
      frequency: 'monthly',
      startDate: '2026-03-10T16:00:00.000Z',
      reminderSettings: { enabled: false, daysBeforeDue: 0 },
    });
  });

  it('rejects an update without any fields', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
      }),
      {
        statusCode: 400,
        code: 'BAD_REQUEST',
        message: 'At least one circle field must be provided',
      },
    );
  });

  it('rejects invalid values and leaves the circle unchanged', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        contributionAmount: 0,
      }),
      {
        statusCode: 400,
        code: 'BAD_REQUEST',
        message: 'Amount must be a positive integer in piasters',
      },
    );

    const persisted = await scenario.circles.findById(scenario.circleId);
    expect(persisted?.contributionAmount.piasters).toBe(15000);
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
        name: 'Not allowed',
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
        name: 'Not allowed',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
        name: 'Not allowed',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });

  it('locks edits after activation', async () => {
    const scenario = await createCircleScenario({ activate: true });

    await expectAppError(
      new UpdateCircleUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        contributionAmount: 20000,
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Circle can only be edited while it is in draft',
      },
    );

    const persisted = await scenario.circles.findById(scenario.circleId);
    expect(persisted?.contributionAmount.piasters).toBe(15000);
  });
});
