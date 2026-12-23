import type {
  NotificationPort,
  PaymentReminderNotification,
} from '../../application/ports/NotificationPort';
import type { Logger } from '../observability/logger';

/**
 * First NotificationPort adapter: logs the reminder without PII or secrets.
 * A real email/SMS provider replaces this outside the current scope.
 */
export class LogNotificationAdapter implements NotificationPort {
  constructor(private readonly logger: Logger) {}

  async sendPaymentReminder(notification: PaymentReminderNotification): Promise<void> {
    this.logger.info('Payment reminder sent', {
      circleId: notification.circleId,
      circleName: notification.circleName,
      cycleNumber: notification.cycleNumber,
      dueDate: notification.dueDate.toISOString(),
      turnId: notification.turnId,
      membershipId: notification.membershipId,
      userId: notification.userId,
    });
  }
}
