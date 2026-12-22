import { Schema, Types, model } from 'mongoose';

import type { MembershipRole } from '../../../domain/entities/Membership';

export interface MembershipRecord {
  _id: Types.ObjectId;
  circleId: Types.ObjectId;
  userId: Types.ObjectId;
  role: MembershipRole;
  createdAt: Date;
}

const membershipSchema = new Schema<MembershipRecord>(
  {
    circleId: { type: Schema.Types.ObjectId, ref: 'Circle', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['organizer', 'member'], required: true },
    createdAt: { type: Date, required: true },
  },
  { collection: 'memberships', versionKey: false },
);

membershipSchema.index(
  { circleId: 1, userId: 1 },
  { unique: true, name: 'memberships_circle_user_unique' },
);

export const MembershipModel = model<MembershipRecord>('Membership', membershipSchema);
