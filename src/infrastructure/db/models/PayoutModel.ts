import { Schema, Types, model } from 'mongoose';

import { PIASTERS_VALIDATION_MESSAGE, isIntegerBetween, isValidPiasters } from './schemaHelpers';

export interface PayoutRecord {
  _id: Types.ObjectId;
  circleId: Types.ObjectId;
  cycleNumber: number;
  recipientTurnId: Types.ObjectId;
  amount: number;
  recordedBy: Types.ObjectId;
  recordedAt: Date;
}

const payoutSchema = new Schema<PayoutRecord>(
  {
    circleId: { type: Schema.Types.ObjectId, ref: 'Circle', required: true },
    cycleNumber: {
      type: Number,
      required: true,
      validate: {
        validator: (value: number) => isIntegerBetween(value, 1, Number.MAX_SAFE_INTEGER),
        message: 'cycleNumber must be a positive integer',
      },
    },
    recipientTurnId: { type: Schema.Types.ObjectId, ref: 'Turn', required: true },
    amount: {
      type: Number,
      required: true,
      validate: { validator: isValidPiasters, message: PIASTERS_VALIDATION_MESSAGE },
    },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    recordedAt: { type: Date, required: true },
  },
  { collection: 'payouts', versionKey: false },
);

payoutSchema.index(
  { circleId: 1, cycleNumber: 1 },
  { unique: true, name: 'payouts_circle_cycle_unique' },
);

export const PayoutModel = model<PayoutRecord>('Payout', payoutSchema);
