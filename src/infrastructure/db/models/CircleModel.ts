import { Schema, Types, model } from 'mongoose';

import type { CircleFrequency, CircleStatus } from '../../../domain/entities/Circle';
import { PIASTERS_VALIDATION_MESSAGE, isIntegerBetween, isValidPiasters } from './schemaHelpers';

export interface ReminderSettingsRecord {
  enabled: boolean;
  daysBeforeDue: number;
}

export interface CircleRecord {
  _id: Types.ObjectId;
  name: string;
  contributionAmount: number;
  frequency: CircleFrequency;
  startDate: Date;
  status: CircleStatus;
  currentCycle: number;
  reminderSettings: ReminderSettingsRecord;
  createdAt: Date;
  updatedAt: Date;
}

const reminderSettingsSchema = new Schema<ReminderSettingsRecord>(
  {
    enabled: { type: Boolean, required: true, default: false },
    daysBeforeDue: {
      type: Number,
      required: true,
      default: 0,
      validate: {
        validator: (value: number) => isIntegerBetween(value, 0, 30),
        message: 'daysBeforeDue must be an integer between 0 and 30',
      },
    },
  },
  { _id: false },
);

const circleSchema = new Schema<CircleRecord>(
  {
    name: { type: String, required: true, minlength: 1, maxlength: 100 },
    contributionAmount: {
      type: Number,
      required: true,
      validate: { validator: isValidPiasters, message: PIASTERS_VALIDATION_MESSAGE },
    },
    frequency: { type: String, enum: ['weekly', 'monthly'], required: true },
    startDate: { type: Date, required: true },
    status: { type: String, enum: ['draft', 'active', 'completed'], required: true },
    currentCycle: {
      type: Number,
      required: true,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'currentCycle must be a non-negative integer',
      },
    },
    reminderSettings: { type: reminderSettingsSchema, required: true },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'circles', versionKey: false },
);

export const CircleModel = model<CircleRecord>('Circle', circleSchema);
