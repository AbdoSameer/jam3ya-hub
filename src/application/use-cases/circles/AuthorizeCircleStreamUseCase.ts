import { requireMember } from '../shared/circleAccess';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';

export interface AuthorizeCircleStreamInput {
  actorId: string;
  circleId: string;
}

export interface AuthorizeCircleStreamDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
}

/**
 * Runs before SSE headers are written so non-members receive a normal 404
 * instead of an opened stream.
 */
export class AuthorizeCircleStreamUseCase {
  constructor(private readonly deps: AuthorizeCircleStreamDependencies) {}

  async execute(input: AuthorizeCircleStreamInput): Promise<void> {
    await requireMember(this.deps, input.circleId, input.actorId);
  }
}
