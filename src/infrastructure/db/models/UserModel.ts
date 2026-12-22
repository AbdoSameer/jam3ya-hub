import { Schema, Types, model } from 'mongoose';

import type { PlatformRole } from '../../../domain/entities/User';

export interface UserRecord {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  platformRole: PlatformRole;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserRecord>(
  {
    email: { type: String, required: true },
    passwordHash: { type: String, required: true, select: false },
    platformRole: { type: String, enum: ['user', 'admin'], required: true, default: 'user' },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'users', versionKey: false },
);

userSchema.index({ email: 1 }, { unique: true, name: 'users_email_unique' });

export const UserModel = model<UserRecord>('User', userSchema);
