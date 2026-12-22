import type { Payout } from '../../../domain/entities/Payout';
import { ConflictError, InternalServerError } from '../../../domain/errors/AppError';
import { toPayoutDto, type PayoutDto } from '../../dto/payoutDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';

export interface RecordPayoutInput {
  actorId: string;
  circleId: string;
}

export interface RecordPayoutOutput {
  payout: PayoutDto;
}

export interface RecordPayoutDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payouts: PayoutRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class RecordPayoutUseCase {
  constructor(private readonly deps: RecordPayoutDependencies) {}

  async execute(input: RecordPayoutInput): Promise<RecordPayoutOutput> {
    const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
    if (circle.status !== 'active') {
      throw new ConflictError('Payouts can only be recorded for an active circle');
    }

    const existing = await this.deps.payouts.findByCircleAndCycle(
      input.circleId,
      circle.currentCycle,
    );
    if (existing) {
      throw new ConflictError('A payout has already been recorded for this cycle');
    }

    const turns = await this.deps.turns.findByCircleId(input.circleId);
    const recipient = turns.find((turn) => turn.turnOrder === circle.currentCycle);
    if (!recipient) {
      throw new InternalServerError('Current turn is missing');
    }

    const payout: Payout = {
      id: this.deps.ids.next(),
      circleId: input.circleId,
      cycleNumber: circle.currentCycle,
      recipientTurnId: recipient.id,
      amount: circle.contributionAmount.multiply(turns.length),
      recordedBy: input.actorId,
      recordedAt: this.deps.clock.now(),
    };
    await this.deps.payouts.save(payout);

    return { payout: toPayoutDto(payout) };
  }
}
