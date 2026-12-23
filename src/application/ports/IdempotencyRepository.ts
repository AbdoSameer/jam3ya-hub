import type { IdempotencyRecord } from '../../domain/entities/IdempotencyRecord';

export interface SaveIdempotencyRecordInput {
  readonly userId: string;
  readonly route: string;
  readonly key: string;
  readonly requestHash: string;
  readonly response: unknown;
  readonly expiresAt: Date;
}

export interface IdempotencyRepository {
  /** Returns an unexpired record for the exact user, route and key scope. */
  find(userId: string, route: string, key: string, now: Date): Promise<IdempotencyRecord | null>;
  /** Inserts or replaces the record for the same user, route and key scope. */
  save(record: SaveIdempotencyRecordInput): Promise<void>;
}
