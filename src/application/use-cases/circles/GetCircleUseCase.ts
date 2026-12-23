import { toCircleDto, type CircleDto } from '../../dto/circleDto';
import { toMembershipDto, type MembershipDto } from '../../dto/membershipDto';
import { toTurnDto, type TurnDto } from '../../dto/turnDto';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireMember } from '../shared/circleAccess';

export interface GetCircleInput {
  actorId: string;
  circleId: string;
}

export interface GetCircleOutput {
  circle: CircleDto;
  memberships: MembershipDto[];
  turns: TurnDto[];
}

export interface GetCircleDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
}

export class GetCircleUseCase {
  constructor(private readonly deps: GetCircleDependencies) {}

  async execute(input: GetCircleInput): Promise<GetCircleOutput> {
    const { circle } = await requireMember(this.deps, input.circleId, input.actorId);
    const [memberships, turns] = await Promise.all([
      this.deps.memberships.findByCircleId(input.circleId),
      this.deps.turns.findByCircleId(input.circleId),
    ]);
    return {
      circle: toCircleDto(circle),
      memberships: memberships.map(toMembershipDto),
      turns: turns.map(toTurnDto),
    };
  }
}
