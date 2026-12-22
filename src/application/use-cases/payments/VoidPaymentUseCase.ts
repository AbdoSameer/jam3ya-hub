import type { Payment } from '../../../domain/entities/Payment';
import { BadRequestError, ConflictError, NotFoundError } from '../../../domain/errors/AppError';
import { toPaymentDto, type PaymentDto } from '../../dto/paymentDto';
import type { Clock } from '../../ports/Clock';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import { requireOrganizer } from '../shared/circleAccess';

const MAX_VOID_REASON_LENGTH = 500;

export interface VoidPaymentInput {
  actorId: string;
  circleId: string;
  paymentId: string;
  reason: string;
}

export interface VoidPaymentOutput {
  payment: PaymentDto;
}

export interface VoidPaymentDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  payments: PaymentRepository;
  payouts: PayoutRepository;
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

    return { payment: toPaymentDto(voided) };
  }
}
