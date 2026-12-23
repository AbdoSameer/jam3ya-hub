import { describe, expect, it } from 'vitest';

import type { PaymentReminderNotification } from '../../../src/application/ports/NotificationPort';
import type { ReminderJobInput } from '../../../src/application/ports/ReminderQueue';
import { PlanCycleRemindersUseCase } from '../../../src/application/use-cases/reminders/PlanCycleRemindersUseCase';
import { SendPaymentReminderUseCase } from '../../../src/application/use-cases/reminders/SendPaymentReminderUseCase';
import type { Circle } from '../../../src/domain/entities/Circle';
import type { Membership } from '../../../src/domain/entities/Membership';
import type { Payment } from '../../../src/domain/entities/Payment';
import type { Turn } from '../../../src/domain/entities/Turn';
import { Money } from '../../../src/domain/value-objects/Money';
import { FixedClock, createTestContext } from '../../helpers/inMemoryRepositories';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const START_DATE = new Date('2026-03-10T16:00:00.000Z');
// 00:30 in Cairo on 2026-03-07 (UTC+2 in March).
const REMINDER_DAY_IN_CAIRO = new Date('2026-03-06T22:30:00.000Z');
// 00:30 in Cairo on 2026-03-08.
const DAY_AFTER_IN_CAIRO = new Date('2026-03-07T22:30:00.000Z');

function makeCircle(overrides: Partial<Circle> = {}): Circle {
  return {
    id: 'circle-1',
    name: 'Family circle',
    contributionAmount: Money.fromPiasters(15000),
    frequency: 'monthly',
    startDate: START_DATE,
    status: 'active',
    currentCycle: 1,
    reminderSettings: { enabled: true, daysBeforeDue: 3 },
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function makeMembership(id: string, userId: string): Membership {
  return {
    id,
    circleId: 'circle-1',
    userId,
    role: id === 'membership-organizer' ? 'organizer' : 'member',
    createdAt: CREATED_AT,
  };
}

function makeTurn(id: string, membershipId: string, turnOrder: number): Turn {
  return {
    id,
    circleId: 'circle-1',
    membershipId,
    turnOrder,
    createdAt: CREATED_AT,
  };
}

function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'payment-1',
    circleId: 'circle-1',
    payerTurnId: 'turn-1',
    cycleNumber: 1,
    amount: Money.fromPiasters(15000),
    status: 'confirmed',
    recordedBy: 'organizer-1',
    recordedAt: CREATED_AT,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
    ...overrides,
  };
}

class RecordingReminderQueue {
  readonly enqueued: ReminderJobInput[] = [];

  async enqueueReminder(input: ReminderJobInput): Promise<void> {
    this.enqueued.push(input);
  }
}

class RecordingNotifications {
  readonly sent: PaymentReminderNotification[] = [];

  async sendPaymentReminder(notification: PaymentReminderNotification): Promise<void> {
    this.sent.push(notification);
  }
}

function setupPlan(now = REMINDER_DAY_IN_CAIRO) {
  const context = createTestContext();
  context.clock = new FixedClock(now);
  const reminderQueue = new RecordingReminderQueue();
  const useCase = new PlanCycleRemindersUseCase({
    circles: context.circles,
    turns: context.turns,
    payments: context.payments,
    reminderQueue,
    clock: context.clock,
  });
  return { context, reminderQueue, useCase };
}

describe('PlanCycleRemindersUseCase', () => {
  it('enqueues reminders only for unpaid shares on the configured Cairo calendar day', async () => {
    const { context, reminderQueue, useCase } = setupPlan();
    await context.circles.save(makeCircle());
    await context.memberships.save(makeMembership('membership-organizer', 'organizer-1'));
    await context.memberships.save(makeMembership('membership-member', 'member-1'));
    await context.turns.replaceForCircle('circle-1', [
      makeTurn('turn-1', 'membership-organizer', 1),
      makeTurn('turn-2', 'membership-member', 2),
      makeTurn('turn-3', 'membership-member', 3),
    ]);
    await context.payments.save(makePayment({ id: 'paid', payerTurnId: 'turn-1' }));
    await context.payments.save(
      makePayment({
        id: 'voided',
        payerTurnId: 'turn-2',
        status: 'voided',
        voidedBy: 'organizer-1',
        voidedAt: CREATED_AT,
        voidReason: 'mistake',
      }),
    );

    const result = await useCase.execute({ circleId: 'circle-1' });

    expect(result).toEqual({ scheduled: 2, reason: null });
    expect(reminderQueue.enqueued).toEqual([
      { circleId: 'circle-1', cycleNumber: 1, turnId: 'turn-2', dateKey: '2026-03-07' },
      { circleId: 'circle-1', cycleNumber: 1, turnId: 'turn-3', dateKey: '2026-03-07' },
    ]);
  });

  it('schedules nothing when every share already has a confirmed payment', async () => {
    const { context, reminderQueue, useCase } = setupPlan();
    await context.circles.save(makeCircle());
    await context.turns.replaceForCircle('circle-1', [makeTurn('turn-1', 'membership-member', 1)]);
    await context.payments.save(makePayment({ payerTurnId: 'turn-1' }));

    const result = await useCase.execute({ circleId: 'circle-1' });

    expect(result).toEqual({ scheduled: 0, reason: null });
    expect(reminderQueue.enqueued).toEqual([]);
  });

  it.each([
    ['missing circle', null],
    ['draft circle', makeCircle({ status: 'draft' })],
    ['completed circle', makeCircle({ status: 'completed' })],
    ['reminders disabled', makeCircle({ reminderSettings: { enabled: false, daysBeforeDue: 3 } })],
    [
      'invalid reminder offset',
      makeCircle({ reminderSettings: { enabled: true, daysBeforeDue: -1 } }),
    ],
  ])('returns circle_not_eligible for a %s', async (_label, circle) => {
    const { context, reminderQueue, useCase } = setupPlan();
    if (circle) {
      await context.circles.save(circle);
    }

    const result = await useCase.execute({ circleId: circle?.id ?? 'missing' });

    expect(result).toEqual({ scheduled: 0, reason: 'circle_not_eligible' });
    expect(reminderQueue.enqueued).toEqual([]);
  });

  it('uses the Cairo calendar date instead of the UTC date', async () => {
    const earlyCairo = setupPlan(REMINDER_DAY_IN_CAIRO);
    await earlyCairo.context.circles.save(makeCircle());
    await earlyCairo.context.turns.replaceForCircle('circle-1', [
      makeTurn('turn-1', 'membership-member', 1),
    ]);
    expect(await earlyCairo.useCase.execute({ circleId: 'circle-1' })).toEqual({
      scheduled: 1,
      reason: null,
    });
    expect(earlyCairo.reminderQueue.enqueued[0]?.dateKey).toBe('2026-03-07');

    const afterMidnightCairo = setupPlan(DAY_AFTER_IN_CAIRO);
    await afterMidnightCairo.context.circles.save(makeCircle());
    await afterMidnightCairo.context.turns.replaceForCircle('circle-1', [
      makeTurn('turn-1', 'membership-member', 1),
    ]);
    expect(await afterMidnightCairo.useCase.execute({ circleId: 'circle-1' })).toEqual({
      scheduled: 0,
      reason: 'not_reminder_day',
    });
    expect(afterMidnightCairo.reminderQueue.enqueued).toEqual([]);
  });

  it('returns not_reminder_day on other dates without enqueueing anything', async () => {
    const { context, reminderQueue, useCase } = setupPlan(new Date('2026-03-05T10:00:00.000Z'));
    await context.circles.save(makeCircle());
    await context.turns.replaceForCircle('circle-1', [makeTurn('turn-1', 'membership-member', 1)]);

    expect(await useCase.execute({ circleId: 'circle-1' })).toEqual({
      scheduled: 0,
      reason: 'not_reminder_day',
    });
    expect(reminderQueue.enqueued).toEqual([]);
  });
});

function setupSend() {
  const context = createTestContext();
  const notifications = new RecordingNotifications();
  const useCase = new SendPaymentReminderUseCase({
    circles: context.circles,
    turns: context.turns,
    memberships: context.memberships,
    payments: context.payments,
    notifications,
  });
  return { context, notifications, useCase };
}

async function seedSendContext(context: ReturnType<typeof createTestContext>): Promise<void> {
  await context.circles.save(makeCircle());
  await context.memberships.save(makeMembership('membership-organizer', 'organizer-1'));
  await context.memberships.save(makeMembership('membership-member', 'member-1'));
  await context.turns.replaceForCircle('circle-1', [makeTurn('turn-1', 'membership-member', 1)]);
}

describe('SendPaymentReminderUseCase', () => {
  it('notifies the member when the share is still unpaid at run time', async () => {
    const { context, notifications, useCase } = setupSend();
    await seedSendContext(context);

    const result = await useCase.execute({
      circleId: 'circle-1',
      cycleNumber: 1,
      turnId: 'turn-1',
    });

    expect(result).toEqual({ sent: true, reason: null });
    expect(notifications.sent).toEqual([
      {
        circleId: 'circle-1',
        circleName: 'Family circle',
        cycleNumber: 1,
        dueDate: START_DATE,
        turnId: 'turn-1',
        membershipId: 'membership-member',
        userId: 'member-1',
      },
    ]);
    expect(notifications.sent[0]?.dueDate.toISOString()).toBe('2026-03-10T16:00:00.000Z');
  });

  it('re-checks payment at run time and skips shares paid after the reminder was scheduled', async () => {
    const { context, notifications, useCase } = setupSend();
    await seedSendContext(context);
    // The reminder was scheduled earlier; the member pays before the job runs.
    await context.payments.save(makePayment({ payerTurnId: 'turn-1' }));

    const result = await useCase.execute({
      circleId: 'circle-1',
      cycleNumber: 1,
      turnId: 'turn-1',
    });

    expect(result).toEqual({ sent: false, reason: 'already_paid' });
    expect(notifications.sent).toEqual([]);
  });

  it('still sends a reminder when the only payment for the share was voided', async () => {
    const { context, notifications, useCase } = setupSend();
    await seedSendContext(context);
    await context.payments.save(
      makePayment({
        payerTurnId: 'turn-1',
        status: 'voided',
        voidedBy: 'organizer-1',
        voidedAt: CREATED_AT,
        voidReason: 'mistake',
      }),
    );

    expect(
      await useCase.execute({ circleId: 'circle-1', cycleNumber: 1, turnId: 'turn-1' }),
    ).toEqual({ sent: true, reason: null });
    expect(notifications.sent).toHaveLength(1);
  });

  it.each([
    ['missing circle', null, 1, 'turn-1', 'circle_not_eligible'],
    ['draft circle', makeCircle({ status: 'draft' }), 1, 'turn-1', 'circle_not_eligible'],
    ['completed circle', makeCircle({ status: 'completed' }), 1, 'turn-1', 'circle_not_eligible'],
    [
      'disabled reminders',
      makeCircle({ reminderSettings: { enabled: false, daysBeforeDue: 3 } }),
      1,
      'turn-1',
      'circle_not_eligible',
    ],
    ['changed cycle', makeCircle({ currentCycle: 2 }), 1, 'turn-1', 'cycle_changed'],
    ['missing turn', makeCircle(), 1, 'missing-turn', 'turn_not_found'],
  ])(
    'returns the skip reason for a %s',
    async (_label, circle, cycleNumber, turnId, expectedReason) => {
      const { context, notifications, useCase } = setupSend();
      if (circle) {
        await context.circles.save(circle);
      }
      await context.memberships.save(makeMembership('membership-member', 'member-1'));
      await context.turns.replaceForCircle('circle-1', [
        makeTurn('turn-1', 'membership-member', 1),
      ]);

      const result = await useCase.execute({
        circleId: circle?.id ?? 'missing',
        cycleNumber,
        turnId,
      });

      expect(result).toEqual({ sent: false, reason: expectedReason });
      expect(notifications.sent).toEqual([]);
    },
  );

  it('skips a turn that belongs to a different circle', async () => {
    const { context, notifications, useCase } = setupSend();
    await seedSendContext(context);
    await context.circles.save(makeCircle({ id: 'circle-2' }));
    await context.turns.replaceForCircle('circle-2', [
      { ...makeTurn('turn-other', 'membership-member', 1), circleId: 'circle-2' },
    ]);

    const result = await useCase.execute({
      circleId: 'circle-1',
      cycleNumber: 1,
      turnId: 'turn-other',
    });

    expect(result).toEqual({ sent: false, reason: 'turn_not_found' });
    expect(notifications.sent).toEqual([]);
  });

  it('skips when the turn membership no longer exists in the circle', async () => {
    const { context, notifications, useCase } = setupSend();
    await context.circles.save(makeCircle());
    await context.turns.replaceForCircle('circle-1', [makeTurn('turn-1', 'missing-membership', 1)]);

    const result = await useCase.execute({
      circleId: 'circle-1',
      cycleNumber: 1,
      turnId: 'turn-1',
    });

    expect(result).toEqual({ sent: false, reason: 'membership_missing' });
    expect(notifications.sent).toEqual([]);
  });
});
