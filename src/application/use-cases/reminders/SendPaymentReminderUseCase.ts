import { dueDateForCycle } from '../../../domain/services/schedule';
import type { NotificationPort } from '../../ports/NotificationPort';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { PaymentRepository } from '../../ports/repositories/PaymentRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';

export interface SendPaymentReminderInput {
  circleId: string;
  cycleNumber: number;
  turnId: string;
}

export type PaymentReminderSkipReason =
  | 'circle_not_eligible'
  | 'cycle_changed'
  | 'turn_not_found'
  | 'already_paid'
  | 'membership_missing';

export interface SendPaymentReminderOutput {
  sent: boolean;
  reason: PaymentReminderSkipReason | null;
}

export interface SendPaymentReminderDependencies {
  circles: CircleRepository;
  turns: TurnRepository;
  memberships: MembershipRepository;
  payments: PaymentRepository;
  notifications: NotificationPort;
}

/**
 * Handles one reminder job. The payment check happens here at run time, so a
 * share paid after the reminder was scheduled never receives a reminder.
 */
export class SendPaymentReminderUseCase {
  constructor(private readonly deps: SendPaymentReminderDependencies) {}

  async execute(input: SendPaymentReminderInput): Promise<SendPaymentReminderOutput> {
    const circle = await this.deps.circles.findById(input.circleId);
    if (!circle || circle.status !== 'active' || !circle.reminderSettings.enabled) {
      return { sent: false, reason: 'circle_not_eligible' };
    }
    if (circle.currentCycle !== input.cycleNumber) {
      return { sent: false, reason: 'cycle_changed' };
    }

    const turn = await this.deps.turns.findByIdForCircle(input.turnId, input.circleId);
    if (!turn) {
      return { sent: false, reason: 'turn_not_found' };
    }

    const existing = await this.deps.payments.findConfirmed(
      input.circleId,
      input.turnId,
      input.cycleNumber,
    );
    if (existing) {
      return { sent: false, reason: 'already_paid' };
    }

    const membership = await this.deps.memberships.findByIdForCircle(
      turn.membershipId,
      input.circleId,
    );
    if (!membership) {
      return { sent: false, reason: 'membership_missing' };
    }

    await this.deps.notifications.sendPaymentReminder({
      circleId: circle.id,
      circleName: circle.name,
      cycleNumber: input.cycleNumber,
      dueDate: dueDateForCycle(circle.startDate, circle.frequency, input.cycleNumber),
      turnId: turn.id,
      membershipId: membership.id,
      userId: membership.userId,
    });
    return { sent: true, reason: null };
  }
}
