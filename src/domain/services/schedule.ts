import { type CircleFrequency, isCircleFrequency } from '../entities/Circle';
import { BadRequestError } from '../errors/AppError';

export const CAIRO_TIME_ZONE = 'Africa/Cairo';

interface LocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

const cairoFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function cairoWallClock(instant: Date): LocalDateTime {
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of cairoFormatter.formatToParts(instant)) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
      default:
        break;
    }
  }

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond: instant.getUTCMilliseconds(),
  };
}

function cairoOffsetMs(instantMs: number): number {
  const wall = cairoWallClock(new Date(instantMs));
  const wallAsUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
    wall.millisecond,
  );
  return wallAsUtc - instantMs;
}

/**
 * Converts a Cairo wall-clock time to UTC. A nonexistent local time
 * (spring-forward gap) lands after the gap, and an ambiguous local time
 * (fall-back overlap) resolves to the standard-time occurrence.
 */
function cairoWallClockToUtc(wall: LocalDateTime): Date {
  const wallAsUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
    wall.millisecond,
  );
  const firstOffset = cairoOffsetMs(wallAsUtc);
  let instantMs = wallAsUtc - firstOffset;
  const secondOffset = cairoOffsetMs(instantMs);
  if (secondOffset !== firstOffset) {
    instantMs = wallAsUtc - secondOffset;
  }
  return new Date(instantMs);
}

function addFrequency(
  start: LocalDateTime,
  frequency: CircleFrequency,
  steps: number,
): LocalDateTime {
  if (frequency === 'weekly') {
    const shifted = new Date(
      Date.UTC(
        start.year,
        start.month - 1,
        start.day + steps * 7,
        start.hour,
        start.minute,
        start.second,
        start.millisecond,
      ),
    );
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
      millisecond: shifted.getUTCMilliseconds(),
    };
  }

  const totalMonths = start.month - 1 + steps;
  const year = start.year + Math.floor(totalMonths / 12);
  const monthIndex = ((totalMonths % 12) + 12) % 12;
  const lastDayOfMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return {
    year,
    month: monthIndex + 1,
    day: Math.min(start.day, lastDayOfMonth),
    hour: start.hour,
    minute: start.minute,
    second: start.second,
    millisecond: start.millisecond,
  };
}

/**
 * Returns the UTC instant of a cycle's due date. The wall-clock time of
 * `startDate` in Africa/Cairo is preserved across DST changes, and monthly
 * dates are clamped to the last day of shorter months.
 */
export function dueDateForCycle(
  startDate: Date,
  frequency: CircleFrequency,
  cycleNumber: number,
): Date {
  if (!isCircleFrequency(frequency)) {
    throw new BadRequestError('Frequency must be weekly or monthly');
  }
  if (!(startDate instanceof Date) || Number.isNaN(startDate.getTime())) {
    throw new BadRequestError('Start date must be a valid date');
  }
  if (!Number.isSafeInteger(cycleNumber) || cycleNumber < 1) {
    throw new BadRequestError('Cycle number must be a positive integer');
  }
  if (cycleNumber === 1) {
    return new Date(startDate.getTime());
  }

  const localDue = addFrequency(cairoWallClock(startDate), frequency, cycleNumber - 1);
  return cairoWallClockToUtc(localDue);
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Returns the `YYYY-MM-DD` calendar date of an instant in Africa/Cairo. */
export function cairoDateKey(instant: Date): string {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new BadRequestError('Date must be a valid date');
  }
  const wall = cairoWallClock(instant);
  return formatDateKey(wall.year, wall.month, wall.day);
}

/**
 * Returns the Cairo calendar date on which a reminder for the given cycle
 * should be sent: `daysBeforeDue` calendar days before the due date.
 */
export function reminderDateKeyForCycle(
  startDate: Date,
  frequency: CircleFrequency,
  cycleNumber: number,
  daysBeforeDue: number,
): string {
  if (!Number.isSafeInteger(daysBeforeDue) || daysBeforeDue < 0 || daysBeforeDue > 30) {
    throw new BadRequestError('Reminder days before due must be an integer between 0 and 30');
  }
  const dueDate = dueDateForCycle(startDate, frequency, cycleNumber);
  const wall = cairoWallClock(dueDate);
  const shifted = new Date(Date.UTC(wall.year, wall.month - 1, wall.day - daysBeforeDue));
  return formatDateKey(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}
