import type { Circle } from '../../../domain/entities/Circle';
import { ConflictError, UnprocessableEntityError } from '../../../domain/errors/AppError';
import { toCircleDto, type CircleDto } from '../../dto/circleDto';
import { OUTBOX_EVENT_TYPES, type CycleClosedEventPayload } from '../../events';
import type { Clock } from '../../ports/Clock';
import type { IdempotencyRepository } from '../../ports/IdempotencyRepository';
import type { OutboxRepository } from '../../ports/OutboxRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';
import { runWrite, type IdempotencyContext } from '../shared/idempotency';

export interface CloseCycleInput {
  actorId: string;
  circleId: string;
  idempotency?: IdempotencyContext | undefined;
}

export interface CloseCycleOutput {
  closedCycleNumber: number;
  circle: CircleDto;
}

export interface CloseCycleDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  payouts: PayoutRepository;
  unitOfWork: UnitOfWork;
  outbox: OutboxRepository;
  idempotency: IdempotencyRepository;
  clock: Clock;
}

export class CloseCycleUseCase {
  constructor(private readonly deps: CloseCycleDependencies) {}

  async execute(input: CloseCycleInput): Promise<CloseCycleOutput> {
    return runWrite(this.deps, input.idempotency, async () => {
      const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
      if (circle.status !== 'active') {
        throw new ConflictError('Only active circles can close a cycle');
      }

      const cycleNumber = circle.currentCycle;
      const turns = await this.deps.turns.findByCircleId(input.circleId);
      const confirmedPayments = await this.deps.payments.findConfirmedByCircleAndCycle(
        input.circleId,
        cycleNumber,
      );
      const paidTurnIds = new Set(confirmedPayments.map((payment) => payment.payerTurnId));
      const everySharePaid = turns.length > 0 && turns.every((turn) => paidTurnIds.has(turn.id));
      if (!everySharePaid) {
        throw new UnprocessableEntityError(
          'Cycle cannot close until every share has a confirmed payment',
        );
      }

      const payout = await this.deps.payouts.findByCircleAndCycle(input.circleId, cycleNumber);
      if (!payout) {
        throw new UnprocessableEntityError('Cycle cannot close until the payout is recorded');
      }

      const isFinalCycle = cycleNumber >= turns.length;
      const closed: Circle = {
        ...circle,
        status: isFinalCycle ? 'completed' : 'active',
        currentCycle: isFinalCycle ? cycleNumber : cycleNumber + 1,
        updatedAt: this.deps.clock.now(),
      };
      await this.deps.circles.save(closed);

      const status = isFinalCycle ? 'completed' : 'active';
      const payload: CycleClosedEventPayload = {
        circleId: closed.id,
        closedCycleNumber: cycleNumber,
        status,
        currentCycle: closed.currentCycle,
      };
      await this.deps.outbox.append({ type: OUTBOX_EVENT_TYPES.cycleClosed, payload });

      return {
        statusCode: 200,
        body: { closedCycleNumber: cycleNumber, circle: toCircleDto(closed) },
      };
    });
  }
}
