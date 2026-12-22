import type { Money } from '../value-objects/Money';

export const CIRCLE_FREQUENCIES = ['weekly', 'monthly'] as const;

export type CircleFrequency = (typeof CIRCLE_FREQUENCIES)[number];

export type CircleStatus = 'draft' | 'active' | 'completed';

export interface ReminderSettings {
  readonly enabled: boolean;
  readonly daysBeforeDue: number;
}

export interface Circle {
  readonly id: string;
  readonly name: string;
  readonly contributionAmount: Money;
  readonly frequency: CircleFrequency;
  readonly startDate: Date;
  readonly status: CircleStatus;
  readonly currentCycle: number;
  readonly reminderSettings: ReminderSettings;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function isCircleFrequency(value: unknown): value is CircleFrequency {
  return value === 'weekly' || value === 'monthly';
}
