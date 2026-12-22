import type { Membership } from '../../../domain/entities/Membership';
import { ConflictError, NotFoundError } from '../../../domain/errors/AppError';
import { toMembershipDto, type MembershipDto } from '../../dto/membershipDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { UserRepository } from '../../ports/repositories/UserRepository';
import { requireOrganizer } from '../shared/circleAccess';

export interface AddMemberInput {
  actorId: string;
  circleId: string;
  userId: string;
}

export interface AddMemberOutput {
  membership: MembershipDto;
}

export interface AddMemberDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  users: UserRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class AddMemberUseCase {
  constructor(private readonly deps: AddMemberDependencies) {}

  async execute(input: AddMemberInput): Promise<AddMemberOutput> {
    const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
    if (circle.status !== 'draft') {
      throw new ConflictError('Members can only be added while the circle is in draft');
    }

    const user = await this.deps.users.findById(input.userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    const existing = await this.deps.memberships.findByCircleAndUser(input.circleId, input.userId);
    if (existing) {
      throw new ConflictError('User is already a member of this circle');
    }

    const membership: Membership = {
      id: this.deps.ids.next(),
      circleId: input.circleId,
      userId: input.userId,
      role: 'member',
      createdAt: this.deps.clock.now(),
    };
    await this.deps.memberships.save(membership);

    return { membership: toMembershipDto(membership) };
  }
}
