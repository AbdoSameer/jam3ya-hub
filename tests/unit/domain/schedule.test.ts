import { describe, expect, it } from 'vitest';

import type { CircleFrequency } from '../../../src/domain/entities/Circle';
import { BadRequestError } from '../../../src/domain/errors/AppError';
import { dueDateForCycle } from '../../../src/domain/services/schedule';

describe('dueDateForCycle', () => {
  it('returns the start instant for the first cycle', () => {
    const start = new Date('2026-03-10T16:00:00.123Z');

    const due = dueDateForCycle(start, 'monthly', 1);

    expect(due.toISOString()).toBe('2026-03-10T16:00:00.123Z');
    expect(due).not.toBe(start);
  });

  it('keeps Cairo wall-clock time for monthly cycles across the DST start', () => {
    // 18:00 in Cairo is UTC+2 in March and UTC+3 in May.
    const start = new Date('2026-03-10T16:00:00.000Z');

    expect(dueDateForCycle(start, 'monthly', 2).toISOString()).toBe('2026-04-10T16:00:00.000Z');
    expect(dueDateForCycle(start, 'monthly', 3).toISOString()).toBe('2026-05-10T15:00:00.000Z');
  });

  it('keeps Cairo wall-clock time for weekly cycles across the DST end', () => {
    // 12:00 in Cairo is UTC+3 on 22 October and UTC+2 on 5 November.
    const start = new Date('2026-10-22T09:00:00.000Z');

    expect(dueDateForCycle(start, 'weekly', 3).toISOString()).toBe('2026-11-05T10:00:00.000Z');
  });

  it('clamps monthly due dates to the last day of shorter months', () => {
    // 10:00 in Cairo (UTC+2).
    const start = new Date('2026-01-31T08:00:00.000Z');

    expect(dueDateForCycle(start, 'monthly', 2).toISOString()).toBe('2026-02-28T08:00:00.000Z');
    expect(dueDateForCycle(start, 'monthly', 3).toISOString()).toBe('2026-03-31T08:00:00.000Z');
  });

  it('crosses year boundaries', () => {
    const start = new Date('2026-11-15T12:00:00.000Z');

    expect(dueDateForCycle(start, 'monthly', 3).toISOString()).toBe('2027-01-15T12:00:00.000Z');
  });

  it('advances weekly cycles by seven calendar days', () => {
    const start = new Date('2026-01-10T16:00:00.000Z');

    expect(dueDateForCycle(start, 'weekly', 2).toISOString()).toBe('2026-01-17T16:00:00.000Z');
  });

  it('shifts nonexistent Cairo wall times forward across the spring DST gap', () => {
    // 00:30 in Cairo on 24 April 2026 does not exist: clocks jump from 00:00 to 01:00.
    const start = new Date('2026-01-23T22:30:00.000Z');

    expect(dueDateForCycle(start, 'monthly', 4).toISOString()).toBe('2026-04-23T22:30:00.000Z');
  });

  it('resolves ambiguous Cairo wall times to the standard-time occurrence', () => {
    // 23:30 in Cairo on 29 October 2026 happens twice; the UTC+2 instant is chosen.
    const start = new Date('2026-09-29T20:30:00.000Z');

    expect(dueDateForCycle(start, 'monthly', 2).toISOString()).toBe('2026-10-29T21:30:00.000Z');
  });

  it('rejects an invalid start date', () => {
    expect(() => dueDateForCycle(new Date('invalid'), 'monthly', 1)).toThrow(BadRequestError);
    expect(() => dueDateForCycle(new Date('invalid'), 'monthly', 1)).toThrow(
      'Start date must be a valid date',
    );
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects cycle number %s', (cycleNumber) => {
    const start = new Date('2026-01-10T16:00:00.000Z');

    expect(() => dueDateForCycle(start, 'monthly', cycleNumber)).toThrow(
      'Cycle number must be a positive integer',
    );
  });

  it('rejects an unsupported frequency', () => {
    const start = new Date('2026-01-10T16:00:00.000Z');

    expect(() => dueDateForCycle(start, 'daily' as unknown as CircleFrequency, 1)).toThrow(
      'Frequency must be weekly or monthly',
    );
  });
});
