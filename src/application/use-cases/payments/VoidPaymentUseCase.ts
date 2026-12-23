import type { Payment } from '../../../domain/entities/Payment';
import { BadRequestError, ConflictError, NotFoundError } from '../../../domain/errors/AppError';
import { toPaymentDto, type PaymentDto } from '../../dto/paymentDto';
import { OUTBOX_EVENT_TYPES, type PaymentVoidedEventPayload } from '../../events';
import type { Clock } from '../../ports/Clock';
import type { IdempotencyRepository } from '../../ports/IdempotencyRepository';
import type { OutboxRepository } from '../../ports/OutboxRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import { requireOrganizer } from '../shared/circleAccess';
import { runWrite, type IdempotencyContext } from '../shared/idempotency';

const MAX_VOID_REASON_LENGTH = 500;

export interface VoidPaymentInput {
  actorId: string;
  circleId: string;
  paymentId: string;
  reason: string;
  idempotency?: IdempotencyContext | undefined;
}

export interface VoidPaymentOutput {
  payment: PaymentDto;
}

export interface VoidPaymentDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  payments: PaymentRepository;
  payouts: PayoutRepository;
  unitOfWork: UnitOfWork;
  outbox: OutboxRepository;
  idempotency: IdempotencyRepository;
  clock: Clock;
}

function normalizeVoidReason(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestError('A void reason is required');
  }
  const reason = value.trim();
  if (reason.length === 0) {
    throw new BadRequestError('A void reason is required');
  }
  if (reason.length > MAX_VOID_REASON_LENGTH) {
    throw new BadRequestError(`Void reason must be at most ${MAX_VOID_REASON_LENGTH} characters`);
  }
  return reason;
}

export class VoidPaymentUseCase {
  constructor(private readonly deps: VoidPaymentDependencies) {}

  async execute(input: VoidPaymentInput): Promise<VoidPaymentOutput> {
    return runWrite(this.deps, input.idempotency, async () => {
      const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
      if (circle.status !== 'active') {
        throw new ConflictError('Payments can only be voided while the circle is active');
      }

      const reason = normalizeVoidReason(input.reason);
      const payment = await this.deps.payments.findByIdForCircle(input.paymentId, input.circleId);
      if (!payment) {
        throw new NotFoundError('Payment not found');
      }
      if (payment.status === 'voided') {
        throw new ConflictError('Payment is already voided');
      }
      if (payment.cycleNumber !== circle.currentCycle) {
        throw new ConflictError('Payments from a closed cycle cannot be voided');
      }
      const payout = await this.deps.payouts.findByCircleAndCycle(
        input.circleId,
        payment.cycleNumber,
      );
      if (payout) {
        throw new ConflictError('Payments cannot be voided after the payout is recorded');
      }

      const voided: Payment = {
        ...payment,
        status: 'voided',
        voidedBy: input.actorId,
        voidedAt: this.deps.clock.now(),
        voidReason: reason,
      };
      await this.deps.payments.save(voided);

      const dto = toPaymentDto(voided);
      const payload: PaymentVoidedEventPayload = {
        circleId: voided.circleId,
        payment: dto,
      };
      await this.deps.outbox.append({ type: OUTBOX_EVENT_TYPES.paymentVoided, payload });

      return { statusCode: 200, body: { payment: dto } };
    });
  }
}
