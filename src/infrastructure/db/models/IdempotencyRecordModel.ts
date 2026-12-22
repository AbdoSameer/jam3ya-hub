import { Schema, Types, model } from 'mongoose';

export interface IdempotencyRecordData {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  route: string;
  key: string;
  requestHash: string;
  response: unknown;
  expiresAt: Date;
}

const idempotencyRecordSchema = new Schema<IdempotencyRecordData>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    route: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    response: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'idempotency_records', versionKey: false },
);

idempotencyRecordSchema.index(
  { userId: 1, route: 1, key: 1 },
  { unique: true, name: 'idempotency_records_user_route_key_unique' },
);
idempotencyRecordSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'idempotency_records_expires_at_ttl' },
);

export const IdempotencyRecordModel = model<IdempotencyRecordData>(
  'IdempotencyRecord',
  idempotencyRecordSchema,
);
