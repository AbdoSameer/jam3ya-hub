import { ConflictError, InternalServerError } from '../../../domain/errors/AppError';
import { dueDateForCycle } from '../../../domain/services/schedule';
import { toMembershipDto, type MembershipDto } from '../../dto/membershipDto';
import { toTurnDto, type TurnDto } from '../../dto/turnDto';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireMember } from '../shared/circleAccess';

export interface GetCurrentTurnInput {
  actorId: string;
  circleId: string;
}

export interface GetCurrentTurnOutput {
  circleId: string;
  cycleNumber: number;
  totalCycles: number;
  dueDate: string;
  turn: TurnDto;
  membership: MembershipDto;
}

export interface GetCurrentTurnDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
}

export class GetCurrentTurnUseCase {
  constructor(private readonly deps: GetCurrentTurnDependencies) {}

  async execute(input: GetCurrentTurnInput): Promise<GetCurrentTurnOutput> {
    const { circle } = await requireMember(this.deps, input.circleId, input.actorId);
    if (circle.status !== 'active') {
      throw new ConflictError('Circle is not active');
    }

    const turns = await this.deps.turns.findByCircleId(input.circleId);
    const currentTurn = turns.find((turn) => turn.turnOrder === circle.currentCycle);
    if (!currentTurn) {
      throw new InternalServerError('Current turn is missing');
    }

    const membership = await this.deps.memberships.findByIdForCircle(
      currentTurn.membershipId,
      input.circleId,
    );
    if (!membership) {
      throw new InternalServerError('Current turn membership is missing');
    }

    const dueDate = dueDateForCycle(circle.startDate, circle.frequency, circle.currentCycle);

    return {
      circleId: circle.id,
      cycleNumber: circle.currentCycle,
      totalCycles: turns.length,
      dueDate: dueDate.toISOString(),
      turn: toTurnDto(currentTurn),
      membership: toMembershipDto(membership),
    };
  }
}
