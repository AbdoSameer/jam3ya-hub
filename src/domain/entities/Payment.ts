import type { Money } from '../value-objects/Money';

export type PaymentStatus = 'confirmed' | 'voided';

export interface Payment {
  readonly id: string;
  readonly circleId: string;
  readonly payerTurnId: string;
  readonly cycleNumber: number;
  readonly amount: Money;
  readonly status: PaymentStatus;
  readonly recordedBy: string;
  readonly recordedAt: Date;
  readonly voidedBy: string | null;
  readonly voidedAt: Date | null;
  readonly voidReason: string | null;
}
