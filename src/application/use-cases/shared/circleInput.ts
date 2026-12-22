import {
  isCircleFrequency,
  type CircleFrequency,
  type ReminderSettings,
} from '../../../domain/entities/Circle';
import { BadRequestError } from '../../../domain/errors/AppError';

const MAX_NAME_LENGTH = 100;
const MAX_REMINDER_DAYS_BEFORE_DUE = 30;

export function normalizeCircleName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestError('Circle name is required');
  }
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw new BadRequestError(`Circle name must be between 1 and ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

export function assertCircleFrequency(value: unknown): CircleFrequency {
  if (!isCircleFrequency(value)) {
    throw new BadRequestError('Frequency must be weekly or monthly');
  }
  return value;
}

export function assertStartDate(value: unknown): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new BadRequestError('Start date must be a valid date');
  }
  return new Date(value.getTime());
}

export function normalizeReminderSettings(value: unknown): ReminderSettings {
  if (typeof value !== 'object' || value === null) {
    throw new BadRequestError('Reminder settings are required');
  }

  const candidate = value as { enabled?: unknown; daysBeforeDue?: unknown };
  if (typeof candidate.enabled !== 'boolean') {
    throw new BadRequestError('Reminder settings enabled must be a boolean');
  }
  if (
    typeof candidate.daysBeforeDue !== 'number' ||
    !Number.isInteger(candidate.daysBeforeDue) ||
    candidate.daysBeforeDue < 0 ||
    candidate.daysBeforeDue > MAX_REMINDER_DAYS_BEFORE_DUE
  ) {
    throw new BadRequestError(
      `Reminder days before due must be an integer between 0 and ${MAX_REMINDER_DAYS_BEFORE_DUE}`,
    );
  }

  return { enabled: candidate.enabled, daysBeforeDue: candidate.daysBeforeDue };
}
