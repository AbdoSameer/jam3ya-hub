import type { Circle } from '../../../domain/entities/Circle';
import type { Membership } from '../../../domain/entities/Membership';
import { ForbiddenError, NotFoundError } from '../../../domain/errors/AppError';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';

export interface CircleAccessRepositories {
  circles: CircleRepository;
  memberships: MembershipRepository;
}

export interface CircleAccess {
  circle: Circle;
  membership: Membership;
}

/**
 * Non-members receive 404 so circle ids cannot be probed.
 */
export async function requireMember(
  repos: CircleAccessRepositories,
  circleId: string,
  actorId: string,
): Promise<CircleAccess> {
  const circle = await repos.circles.findById(circleId);
  if (!circle) {
    throw new NotFoundError('Circle not found');
  }

  const membership = await repos.memberships.findByCircleAndUser(circleId, actorId);
  if (!membership) {
    throw new NotFoundError('Circle not found');
  }

  return { circle, membership };
}

export async function requireOrganizer(
  repos: CircleAccessRepositories,
  circleId: string,
  actorId: string,
): Promise<CircleAccess> {
  const access = await requireMember(repos, circleId, actorId);
  if (access.membership.role !== 'organizer') {
    throw new ForbiddenError('Only the circle organizer can perform this action');
  }
  return access;
}
