import type { PaymentDto } from './dto/paymentDto';
import type { PayoutDto } from './dto/payoutDto';

export const OUTBOX_EVENT_TYPES = {
  circleActivated: 'circle.activated',
  paymentRecorded: 'payment.recorded',
  paymentVoided: 'payment.voided',
  payoutRecorded: 'payout.recorded',
  cycleClosed: 'cycle.closed',
} as const;

export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[keyof typeof OUTBOX_EVENT_TYPES];

export interface CircleEventPayload {
  readonly circleId: string;
}

export interface PaymentRecordedEventPayload extends CircleEventPayload {
  readonly payment: PaymentDto;
}

export interface PaymentVoidedEventPayload extends CircleEventPayload {
  readonly payment: PaymentDto;
}

export interface PayoutRecordedEventPayload extends CircleEventPayload {
  readonly payout: PayoutDto;
}

export interface CircleActivatedEventPayload extends CircleEventPayload {
  readonly currentCycle: number;
}

export interface CycleClosedEventPayload extends CircleEventPayload {
  readonly closedCycleNumber: number;
  readonly status: 'active' | 'completed';
  readonly currentCycle: number;
}
