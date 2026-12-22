import { Schema, Types, model } from 'mongoose';

export interface OutboxEventRecord {
  _id: Types.ObjectId;
  eventId: string;
  type: string;
  payload: unknown;
  correlationId: string;
  claimedAt: Date | null;
  publishedAt: Date | null;
}

const outboxEventSchema = new Schema<OutboxEventRecord>(
  {
    eventId: { type: String, required: true },
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    correlationId: { type: String, required: true },
    claimedAt: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
  },
  { collection: 'outbox_events', versionKey: false },
);

outboxEventSchema.index({ eventId: 1 }, { unique: true, name: 'outbox_events_event_id_unique' });
outboxEventSchema.index({ publishedAt: 1, claimedAt: 1 }, { name: 'outbox_events_pending' });

export const OutboxEventModel = model<OutboxEventRecord>('OutboxEvent', outboxEventSchema);
