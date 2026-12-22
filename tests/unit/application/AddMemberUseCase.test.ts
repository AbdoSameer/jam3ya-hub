import { describe, expect, it } from 'vitest';

import { AddMemberUseCase } from '../../../src/application/use-cases/memberships/AddMemberUseCase';
import { createCircleScenario } from '../../helpers/circleScenario';
import { makeUser } from '../../helpers/inMemoryRepositories';
import { expectAppError } from '../../helpers/assertions';

describe('AddMemberUseCase', () => {
  it('lets the organizer add a registered user to a draft circle', async () => {
    const scenario = await createCircleScenario({ activate: false });
    scenario.users.add(makeUser('user-member-c'));

    const result = await new AddMemberUseCase(scenario).execute({
      actorId: scenario.organizerId,
      circleId: scenario.circleId,
      userId: 'user-member-c',
    });

    expect(result.membership).toMatchObject({
      circleId: scenario.circleId,
      userId: 'user-member-c',
      role: 'member',
      createdAt: '2026-01-01T10:00:00.000Z',
    });
    await expect(
      scenario.memberships.findByCircleAndUser(scenario.circleId, 'user-member-c'),
    ).resolves.toMatchObject({ id: result.membership.id, role: 'member' });
  });

  it('rejects a user who is already a member, including the organizer', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        userId: scenario.memberAId,
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'User is already a member of this circle',
      },
    );
    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        userId: scenario.organizerId,
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'User is already a member of this circle',
      },
    );
  });

  it('rejects an unknown user', async () => {
    const scenario = await createCircleScenario({ activate: false });

    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        userId: 'missing-user',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'User not found' },
    );
    await expect(
      scenario.memberships.findByCircleAndUser(scenario.circleId, 'missing-user'),
    ).resolves.toBeNull();
  });

  it('is forbidden for a non-organizer member', async () => {
    const scenario = await createCircleScenario({ activate: false });
    scenario.users.add(makeUser('user-member-c'));

    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.memberAId,
        circleId: scenario.circleId,
        userId: 'user-member-c',
      }),
      { statusCode: 403, code: 'FORBIDDEN' },
    );
  });

  it('returns not found to non-members and for unknown circles', async () => {
    const scenario = await createCircleScenario({ activate: false });
    scenario.users.add(makeUser('user-member-c'));

    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: 'user-outsider',
        circleId: scenario.circleId,
        userId: 'user-member-c',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: 'missing-circle',
        userId: 'user-member-c',
      }),
      { statusCode: 404, code: 'NOT_FOUND', message: 'Circle not found' },
    );
  });

  it('does not allow new members after activation', async () => {
    const scenario = await createCircleScenario({ activate: true });
    scenario.users.add(makeUser('user-member-c'));

    await expectAppError(
      new AddMemberUseCase(scenario).execute({
        actorId: scenario.organizerId,
        circleId: scenario.circleId,
        userId: 'user-member-c',
      }),
      {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Members can only be added while the circle is in draft',
      },
    );
    await expect(
      scenario.memberships.findByCircleAndUser(scenario.circleId, 'user-member-c'),
    ).resolves.toBeNull();
  });
});
