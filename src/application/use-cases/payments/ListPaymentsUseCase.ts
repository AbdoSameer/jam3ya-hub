import { BadRequestError } from '../../../domain/errors/AppError';
import { toPaymentDto, type PaymentDto } from '../../dto/paymentDto';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import { requireMember } from '../shared/circleAccess';

export interface ListPaymentsInput {
  actorId: string;
  circleId: string;
  cycleNumber?: number | undefined;
}

export interface ListPaymentsOutput {
  payments: PaymentDto[];
}

export interface ListPaymentsDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  payments: PaymentRepository;
}

export class ListPaymentsUseCase {
  constructor(private readonly deps: ListPaymentsDependencies) {}

  async execute(input: ListPaymentsInput): Promise<ListPaymentsOutput> {
    await requireMember(this.deps, input.circleId, input.actorId);
    if (
      input.cycleNumber !== undefined &&
      (!Number.isSafeInteger(input.cycleNumber) || input.cycleNumber < 1)
    ) {
      throw new BadRequestError('Cycle number must be a positive integer');
    }
    const payments = await this.deps.payments.findByCircleId(input.circleId);
    const filtered =
      input.cycleNumber === undefined
        ? payments
        : payments.filter((payment) => payment.cycleNumber === input.cycleNumber);
    filtered.sort((left, right) => {
      if (left.cycleNumber !== right.cycleNumber) {
        return left.cycleNumber - right.cycleNumber;
      }
      return left.recordedAt.getTime() - right.recordedAt.getTime();
    });
    return { payments: filtered.map(toPaymentDto) };
  }
}
