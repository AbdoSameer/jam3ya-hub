import type { Payment, PaymentStatus } from '../../domain/entities/Payment';

export interface PaymentDto {
  id: string;
  circleId: string;
  payerTurnId: string;
  cycleNumber: number;
  amount: number;
  status: PaymentStatus;
  recordedBy: string;
  recordedAt: string;
  voidedBy: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export function toPaymentDto(payment: Payment): PaymentDto {
  return {
    id: payment.id,
    circleId: payment.circleId,
    payerTurnId: payment.payerTurnId,
    cycleNumber: payment.cycleNumber,
    amount: payment.amount.piasters,
    status: payment.status,
    recordedBy: payment.recordedBy,
    recordedAt: payment.recordedAt.toISOString(),
    voidedBy: payment.voidedBy,
    voidedAt: payment.voidedAt === null ? null : payment.voidedAt.toISOString(),
    voidReason: payment.voidReason,
  };
}
