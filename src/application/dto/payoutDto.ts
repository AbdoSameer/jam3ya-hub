import type { Payout } from '../../domain/entities/Payout';

export interface PayoutDto {
  id: string;
  circleId: string;
  cycleNumber: number;
  recipientTurnId: string;
  amount: number;
  recordedBy: string;
  recordedAt: string;
}

export function toPayoutDto(payout: Payout): PayoutDto {
  return {
    id: payout.id,
    circleId: payout.circleId,
    cycleNumber: payout.cycleNumber,
    recipientTurnId: payout.recipientTurnId,
    amount: payout.amount.piasters,
    recordedBy: payout.recordedBy,
    recordedAt: payout.recordedAt.toISOString(),
  };
}
