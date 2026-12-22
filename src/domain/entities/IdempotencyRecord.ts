export interface IdempotencyRecord {
  readonly userId: string;
  readonly route: string;
  readonly key: string;
  readonly requestHash: string;
  readonly response: unknown;
  readonly expiresAt: Date;
}
