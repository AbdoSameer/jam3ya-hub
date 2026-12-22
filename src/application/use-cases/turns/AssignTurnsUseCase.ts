import type { Turn } from '../../../domain/entities/Turn';
import {
  BadRequestError,
  ConflictError,
  UnprocessableEntityError,
} from '../../../domain/errors/AppError';
import { toTurnDto, type TurnDto } from '../../dto/turnDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';

export interface AssignTurnsInput {
  actorId: string;
  circleId: string;
  /**
   * Membership ids in payout order; position in the array defines the turn
   * order. A membership may appear more than once because each turn is one
   * share.
   */
  membershipIds: string[];
}

export interface AssignTurnsOutput {
  turns: TurnDto[];
}

export interface AssignTurnsDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class AssignTurnsUseCase {
  constructor(private readonly deps: AssignTurnsDependencies) {}

  async execute(input: AssignTurnsInput): Promise<AssignTurnsOutput> {
    const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
    if (circle.status !== 'draft') {
      throw new ConflictError('Turns can only be assigned while the circle is in draft');
    }
    if (!Array.isArray(input.membershipIds)) {
      throw new BadRequestError('Membership ids must be an array');
    }

    const memberships = await this.deps.memberships.findByCircleId(input.circleId);
    const knownMembershipIds = new Set(memberships.map((membership) => membership.id));
    for (const membershipId of input.membershipIds) {
      if (!knownMembershipIds.has(membershipId)) {
        throw new UnprocessableEntityError('Every turn must reference a membership of this circle');
      }
    }

    const now = this.deps.clock.now();
    const turns: Turn[] = input.membershipIds.map((membershipId, index) => ({
      id: this.deps.ids.next(),
      circleId: input.circleId,
      membershipId,
      turnOrder: index + 1,
      createdAt: now,
    }));

    await this.deps.turns.replaceForCircle(input.circleId, turns);

    return { turns: turns.map(toTurnDto) };
  }
}
