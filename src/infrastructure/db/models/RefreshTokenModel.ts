import { Schema, Types, model } from 'mongoose';

export interface RefreshTokenRecord {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

const refreshTokenSchema = new Schema<RefreshTokenRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
  },
  { collection: 'refresh_tokens', versionKey: false },
);

refreshTokenSchema.index(
  { tokenHash: 1 },
  { unique: true, name: 'refresh_tokens_token_hash_unique' },
);
refreshTokenSchema.index({ userId: 1 }, { name: 'refresh_tokens_user_id' });

export const RefreshTokenModel = model<RefreshTokenRecord>('RefreshToken', refreshTokenSchema);
