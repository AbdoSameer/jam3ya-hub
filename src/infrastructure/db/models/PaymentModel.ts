import { Schema, Types, model } from 'mongoose';

import type { PaymentStatus } from '../../../domain/entities/Payment';
import { PIASTERS_VALIDATION_MESSAGE, isIntegerBetween, isValidPiasters } from './schemaHelpers';

export interface PaymentRecord {
  _id: Types.ObjectId;
  circleId: Types.ObjectId;
  payerTurnId: Types.ObjectId;
  cycleNumber: number;
  amount: number;
  status: PaymentStatus;
  recordedBy: Types.ObjectId;
  recordedAt: Date;
  voidedBy: Types.ObjectId | null;
  voidedAt: Date | null;
  voidReason: string | null;
}

const paymentSchema = new Schema<PaymentRecord>(
  {
    circleId: { type: Schema.Types.ObjectId, ref: 'Circle', required: true },
    payerTurnId: { type: Schema.Types.ObjectId, ref: 'Turn', required: true },
    cycleNumber: {
      type: Number,
      required: true,
      validate: {
        validator: (value: number) => isIntegerBetween(value, 1, Number.MAX_SAFE_INTEGER),
        message: 'cycleNumber must be a positive integer',
      },
    },
    amount: {
      type: Number,
      required: true,
      validate: { validator: isValidPiasters, message: PIASTERS_VALIDATION_MESSAGE },
    },
    status: { type: String, enum: ['confirmed', 'voided'], required: true },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    recordedAt: { type: Date, required: true },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidedAt: { type: Date, default: null },
    voidReason: { type: String, default: null, maxlength: 500 },
  },
  { collection: 'payments', versionKey: false },
);

paymentSchema.index(
  { circleId: 1, payerTurnId: 1, cycleNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'confirmed' },
    name: 'payments_confirmed_turn_cycle_unique',
  },
);
paymentSchema.index(
  { circleId: 1, cycleNumber: 1 },
  {
    partialFilterExpression: { status: 'confirmed' },
    name: 'payments_confirmed_circle_cycle',
  },
);

export const PaymentModel = model<PaymentRecord>('Payment', paymentSchema);
