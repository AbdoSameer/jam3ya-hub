import { randomUUID } from 'node:crypto';

import type {
  OutboxRepository,
  OutboxEventInput,
} from '../../../application/ports/OutboxRepository';
import type { OutboxEvent } from '../../../domain/entities/OutboxEvent';
import { getCorrelationId } from '../../observability/requestContext';
import { OutboxEventModel, type OutboxEventRecord } from '../models';
import { cloneNullableDate } from './repositoryHelpers';

function toDomain(record: OutboxEventRecord): OutboxEvent {
  return {
    eventId: record.eventId,
    type: record.type,
    payload: record.payload,
    correlationId: record.correlationId,
    claimedAt: cloneNullableDate(record.claimedAt),
    publishedAt: cloneNullableDate(record.publishedAt),
  };
}

export class MongoOutboxRepository implements OutboxRepository {
  async append(event: OutboxEventInput): Promise<void> {
    await OutboxEventModel.create({
      eventId: randomUUID(),
      type: event.type,
      payload: event.payload,
      correlationId: getCorrelationId() ?? 'system',
      claimedAt: null,
      publishedAt: null,
    });
  }

  async claimNext(now: Date, staleBefore: Date): Promise<OutboxEvent | null> {
    const record = await OutboxEventModel.findOneAndUpdate(
      {
        publishedAt: null,
        $or: [{ claimedAt: null }, { claimedAt: { $lt: staleBefore } }],
      },
      { $set: { claimedAt: now } },
      { sort: { _id: 1 }, returnDocument: 'after' },
    )
      .lean<OutboxEventRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async markPublished(eventId: string, publishedAt: Date): Promise<void> {
    await OutboxEventModel.updateOne(
      { eventId, publishedAt: null },
      { $set: { publishedAt } },
    ).exec();
  }
}
