import type { Payment } from '../../../domain/entities/Payment';
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../../domain/errors/AppError';
import { Money } from '../../../domain/value-objects/Money';
import { toPaymentDto, type PaymentDto } from '../../dto/paymentDto';
import { OUTBOX_EVENT_TYPES, type PaymentRecordedEventPayload } from '../../events';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { IdempotencyRepository } from '../../ports/IdempotencyRepository';
import type { OutboxRepository } from '../../ports/OutboxRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';
import { runWrite, type IdempotencyContext } from '../shared/idempotency';

export interface RecordPaymentInput {
  actorId: string;
  circleId: string;
  payerTurnId: string;
  cycleNumber: number;
  amount: number;
  idempotency?: IdempotencyContext | undefined;
}

export interface RecordPaymentOutput {
  payment: PaymentDto;
}

export interface RecordPaymentDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  unitOfWork: UnitOfWork;
  outbox: OutboxRepository;
  idempotency: IdempotencyRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class RecordPaymentUseCase {
  constructor(private readonly deps: RecordPaymentDependencies) {}

  async execute(input: RecordPaymentInput): Promise<RecordPaymentOutput> {
    return runWrite(this.deps, input.idempotency, async () => {
      const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
      if (circle.status !== 'active') {
        throw new ConflictError('Payments can only be recorded for an active circle');
      }
      if (!Number.isSafeInteger(input.cycleNumber) || input.cycleNumber !== circle.currentCycle) {
        throw new UnprocessableEntityError('Payments can only be recorded for the current cycle');
      }

      const turn = await this.deps.turns.findByIdForCircle(input.payerTurnId, input.circleId);
      if (!turn) {
        throw new NotFoundError('Turn not found');
      }

      const amount = Money.fromPiasters(input.amount);
      if (!amount.equals(circle.contributionAmount)) {
        throw new UnprocessableEntityError(
          'Payment amount must equal the circle contribution amount',
        );
      }

      const existing = await this.deps.payments.findConfirmed(
        input.circleId,
        input.payerTurnId,
        input.cycleNumber,
      );
      if (existing) {
        throw new ConflictError('A confirmed payment already exists for this turn and cycle');
      }

      const payment: Payment = {
        id: this.deps.ids.next(),
        circleId: input.circleId,
        payerTurnId: input.payerTurnId,
        cycleNumber: input.cycleNumber,
        amount,
        status: 'confirmed',
        recordedBy: input.actorId,
        recordedAt: this.deps.clock.now(),
        voidedBy: null,
        voidedAt: null,
        voidReason: null,
      };
      await this.deps.payments.save(payment);

      const dto = toPaymentDto(payment);
      const payload: PaymentRecordedEventPayload = {
        circleId: payment.circleId,
        payment: dto,
      };
      await this.deps.outbox.append({ type: OUTBOX_EVENT_TYPES.paymentRecorded, payload });

      return { statusCode: 201, body: { payment: dto } };
    });
  }
}
