export interface PaymentReminderNotification {
  readonly circleId: string;
  readonly circleName: string;
  readonly cycleNumber: number;
  readonly dueDate: Date;
  readonly turnId: string;
  readonly membershipId: string;
  readonly userId: string;
}

export interface NotificationPort {
  sendPaymentReminder(notification: PaymentReminderNotification): Promise<void>;
}
