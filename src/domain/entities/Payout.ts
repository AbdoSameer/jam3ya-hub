import type { Money } from '../value-objects/Money';

export interface Payout {
  readonly id: string;
  readonly circleId: string;
  readonly cycleNumber: number;
  readonly recipientTurnId: string;
  readonly amount: Money;
  readonly recordedBy: string;
  readonly recordedAt: Date;
}
