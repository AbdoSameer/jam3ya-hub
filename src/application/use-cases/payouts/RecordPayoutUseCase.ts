import type { Payout } from '../../../domain/entities/Payout';
import { ConflictError, InternalServerError } from '../../../domain/errors/AppError';
import { toPayoutDto, type PayoutDto } from '../../dto/payoutDto';
import { OUTBOX_EVENT_TYPES, type PayoutRecordedEventPayload } from '../../events';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { IdempotencyRepository } from '../../ports/IdempotencyRepository';
import type { OutboxRepository } from '../../ports/OutboxRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';
import { runWrite, type IdempotencyContext } from '../shared/idempotency';

export interface RecordPayoutInput {
  actorId: string;
  circleId: string;
  idempotency?: IdempotencyContext | undefined;
}

export interface RecordPayoutOutput {
  payout: PayoutDto;
}

export interface RecordPayoutDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payouts: PayoutRepository;
  unitOfWork: UnitOfWork;
  outbox: OutboxRepository;
  idempotency: IdempotencyRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class RecordPayoutUseCase {
  constructor(private readonly deps: RecordPayoutDependencies) {}

  async execute(input: RecordPayoutInput): Promise<RecordPayoutOutput> {
    return runWrite(this.deps, input.idempotency, async () => {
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

      const dto = toPayoutDto(payout);
      const payload: PayoutRecordedEventPayload = {
        circleId: payout.circleId,
        payout: dto,
      };
      await this.deps.outbox.append({ type: OUTBOX_EVENT_TYPES.payoutRecorded, payload });

      return { statusCode: 201, body: { payout: dto } };
    });
  }
}
