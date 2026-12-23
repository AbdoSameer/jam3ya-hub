import type { OutboxEvent } from '../../domain/entities/OutboxEvent';

export interface OutboxEventInput {
  readonly type: string;
  readonly payload: unknown;
}

export interface OutboxRepository {
  append(event: OutboxEventInput): Promise<void>;
  claimNext(now: Date, staleBefore: Date): Promise<OutboxEvent | null>;
  markPublished(eventId: string, publishedAt: Date): Promise<void>;
}
