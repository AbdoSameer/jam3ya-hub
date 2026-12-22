import { describe, expect, it } from 'vitest';

import {
  CreateCircleUseCase,
  type CreateCircleInput,
} from '../../../src/application/use-cases/circles/CreateCircleUseCase';
import type { CircleFrequency } from '../../../src/domain/entities/Circle';
import { createTestContext } from '../../helpers/inMemoryRepositories';

const START_DATE = new Date('2026-01-10T16:00:00.000Z');
const INVALID_AMOUNT_MESSAGE = 'Amount must be a positive integer in piasters';

const baseInput: CreateCircleInput = {
  actorId: 'user-organizer',
  name: 'Family circle',
  contributionAmount: 15000,
  frequency: 'monthly',
  startDate: START_DATE,
};

const invalidInputs: Array<{ label: string; input: CreateCircleInput; message: string }> = [
  {
    label: 'a blank name',
    input: { ...baseInput, name: '   ' },
    message: 'Circle name must be between 1 and 100 characters',
  },
  {
    label: 'a name longer than 100 characters',
    input: { ...baseInput, name: 'a'.repeat(101) },
    message: 'Circle name must be between 1 and 100 characters',
  },
  {
    label: 'a zero contribution amount',
    input: { ...baseInput, contributionAmount: 0 },
    message: INVALID_AMOUNT_MESSAGE,
  },
  {
    label: 'a fractional contribution amount',
    input: { ...baseInput, contributionAmount: 10.5 },
    message: INVALID_AMOUNT_MESSAGE,
  },
  {
    label: 'an unsupported frequency',
    input: { ...baseInput, frequency: 'daily' as unknown as CircleFrequency },
    message: 'Frequency must be weekly or monthly',
  },
  {
    label: 'an invalid start date',
    input: { ...baseInput, startDate: new Date('not-a-date') },
    message: 'Start date must be a valid date',
  },
  {
    label: 'negative reminder days',
    input: { ...baseInput, reminderSettings: { enabled: true, daysBeforeDue: -1 } },
    message: 'Reminder days before due must be an integer between 0 and 30',
  },
  {
    label: 'more than 30 reminder days',
    input: { ...baseInput, reminderSettings: { enabled: true, daysBeforeDue: 31 } },
    message: 'Reminder days before due must be an integer between 0 and 30',
  },
  {
    label: 'fractional reminder days',
    input: { ...baseInput, reminderSettings: { enabled: true, daysBeforeDue: 1.5 } },
    message: 'Reminder days before due must be an integer between 0 and 30',
  },
  {
    label: 'a non-boolean reminder switch',
    input: {
      ...baseInput,
      reminderSettings: { enabled: 'yes' as unknown as boolean, daysBeforeDue: 1 },
    },
    message: 'Reminder settings enabled must be a boolean',
  },
];

describe('CreateCircleUseCase', () => {
  it('creates a draft circle and its organizer membership', async () => {
    const context = createTestContext();

    const result = await new CreateCircleUseCase(context).execute({
      actorId: 'user-organizer',
      name: '  Family circle  ',
      contributionAmount: 15000,
      frequency: 'monthly',
      startDate: START_DATE,
    });

    expect(result.circle).toEqual({
      id: 'id-1',
      name: 'Family circle',
      contributionAmount: 15000,
      frequency: 'monthly',
      startDate: '2026-01-10T16:00:00.000Z',
      status: 'draft',
      currentCycle: 0,
      reminderSettings: { enabled: false, daysBeforeDue: 0 },
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
    });
    expect(result.membership).toEqual({
      id: 'id-2',
      circleId: 'id-1',
      userId: 'user-organizer',
      role: 'organizer',
      createdAt: '2026-01-01T10:00:00.000Z',
    });
    await expect(context.circles.findById('id-1')).resolves.toMatchObject({
      name: 'Family circle',
      status: 'draft',
      currentCycle: 0,
    });
    await expect(
      context.memberships.findByCircleAndUser('id-1', 'user-organizer'),
    ).resolves.toMatchObject({ role: 'organizer' });
  });

  it('stores provided reminder settings', async () => {
    const context = createTestContext();

    const result = await new CreateCircleUseCase(context).execute({
      ...baseInput,
      reminderSettings: { enabled: true, daysBeforeDue: 3 },
    });

    expect(result.circle.reminderSettings).toEqual({ enabled: true, daysBeforeDue: 3 });
    await expect(context.circles.findById('id-1')).resolves.toMatchObject({
      reminderSettings: { enabled: true, daysBeforeDue: 3 },
    });
  });

  it.each(invalidInputs)('rejects $label without side effects', async ({ input, message }) => {
    const context = createTestContext();

    await expect(new CreateCircleUseCase(context).execute(input)).rejects.toThrow(message);
    expect(context.ids.next()).toBe('id-1');
    await expect(context.circles.findById('id-1')).resolves.toBeNull();
    await expect(
      context.memberships.findByCircleAndUser('id-1', 'user-organizer'),
    ).resolves.toBeNull();
  });
});
