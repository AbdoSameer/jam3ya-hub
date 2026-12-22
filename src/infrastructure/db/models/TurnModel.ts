import { Schema, Types, model } from 'mongoose';

export interface TurnRecord {
  _id: Types.ObjectId;
  circleId: Types.ObjectId;
  membershipId: Types.ObjectId;
  turnOrder: number;
  createdAt: Date;
}

const turnSchema = new Schema<TurnRecord>(
  {
    circleId: { type: Schema.Types.ObjectId, ref: 'Circle', required: true },
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
    turnOrder: {
      type: Number,
      required: true,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'turnOrder must be a positive integer',
      },
    },
    createdAt: { type: Date, required: true },
  },
  { collection: 'turns', versionKey: false },
);

turnSchema.index(
  { circleId: 1, turnOrder: 1 },
  { unique: true, name: 'turns_circle_order_unique' },
);

export const TurnModel = model<TurnRecord>('Turn', turnSchema);
