import {
  cairoDateKey,
  dueDateForCycle,
  reminderDateKeyForCycle,
} from '../../../domain/services/schedule';
import type { Clock } from '../../ports/Clock';
import type { ReminderQueuePort } from '../../ports/ReminderQueue';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';

export interface PlanCycleRemindersInput {
  circleId: string;
}

export interface PlanCycleRemindersOutput {
  scheduled: number;
  reason: 'circle_not_eligible' | 'not_reminder_day' | null;
}

export interface PlanCycleRemindersDependencies {
  circles: CircleRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  reminderQueue: ReminderQueuePort;
  clock: Clock;
}

/**
 * Runs from the recurring scheduler job. It only enqueues per-share reminder
 * jobs on the configured Cairo calendar day and skips shares that already have
 * a confirmed payment. The per-share worker re-checks the payment at run time.
 */
export class PlanCycleRemindersUseCase {
  constructor(private readonly deps: PlanCycleRemindersDependencies) {}

  async execute(input: PlanCycleRemindersInput): Promise<PlanCycleRemindersOutput> {
    const circle = await this.deps.circles.findById(input.circleId);
    if (
      !circle ||
      circle.status !== 'active' ||
      !circle.reminderSettings.enabled ||
      circle.reminderSettings.daysBeforeDue < 0
    ) {
      return { scheduled: 0, reason: 'circle_not_eligible' };
    }

    const cycleNumber = circle.currentCycle;
    const todayKey = cairoDateKey(this.deps.clock.now());
    const reminderDateKey = reminderDateKeyForCycle(
      circle.startDate,
      circle.frequency,
      cycleNumber,
      circle.reminderSettings.daysBeforeDue,
    );
    if (todayKey !== reminderDateKey) {
      return { scheduled: 0, reason: 'not_reminder_day' };
    }
    // Validate the schedule (also guarantees a valid due date for the cycle).
    dueDateForCycle(circle.startDate, circle.frequency, cycleNumber);

    const turns = await this.deps.turns.findByCircleId(input.circleId);
    let scheduled = 0;
    for (const turn of turns) {
      const paid = await this.deps.payments.findConfirmed(input.circleId, turn.id, cycleNumber);
      if (paid) {
        continue;
      }
      await this.deps.reminderQueue.enqueueReminder({
        circleId: input.circleId,
        cycleNumber,
        turnId: turn.id,
        dateKey: todayKey,
      });
      scheduled += 1;
    }
    return { scheduled, reason: null };
  }
}
