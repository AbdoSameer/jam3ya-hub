export interface OutboxEvent {
  readonly eventId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly correlationId: string;
  readonly claimedAt: Date | null;
  readonly publishedAt: Date | null;
}
