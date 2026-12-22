import type { Payment } from '../../../domain/entities/Payment';
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../../domain/errors/AppError';
import { Money } from '../../../domain/value-objects/Money';
import { toPaymentDto, type PaymentDto } from '../../dto/paymentDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';

export interface RecordPaymentInput {
  actorId: string;
  circleId: string;
  payerTurnId: string;
  cycleNumber: number;
  amount: number;
}

export interface RecordPaymentOutput {
  payment: PaymentDto;
}

export interface RecordPaymentDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  clock: Clock;
  ids: IdGenerator;
}

export class RecordPaymentUseCase {
  constructor(private readonly deps: RecordPaymentDependencies) {}

  async execute(input: RecordPaymentInput): Promise<RecordPaymentOutput> {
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

    return { payment: toPaymentDto(payment) };
  }
}
