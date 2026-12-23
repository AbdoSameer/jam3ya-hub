export const QUEUE_NAMES = {
  events: 'domain-events',
  reminders: 'payment-reminders',
  deadLetters: 'dead-letter',
} as const;

export const JOB_NAMES = {
  deliverDomainEvent: 'deliver-domain-event',
  planCycleReminders: 'plan-cycle-reminders',
  sendPaymentReminder: 'send-payment-reminder',
} as const;

export type ReminderJobName =
  typeof JOB_NAMES.planCycleReminders | typeof JOB_NAMES.sendPaymentReminder;

export interface ReminderPlanJobData {
  readonly circleId: string;
  readonly correlationId: string;
}

export interface ReminderSendJobData {
  readonly circleId: string;
  readonly cycleNumber: number;
  readonly turnId: string;
  readonly dateKey: string;
  readonly correlationId: string;
}

export type ReminderJobData = ReminderPlanJobData | ReminderSendJobData;

export const REMINDER_SCHEDULER_PREFIX = 'reminder-scheduler-';

export function reminderSchedulerId(circleId: string): string {
  return `${REMINDER_SCHEDULER_PREFIX}${circleId}`;
}

export function reminderJobId(input: {
  circleId: string;
  cycleNumber: number;
  turnId: string;
  dateKey: string;
}): string {
  return `reminder-${input.circleId}-${input.cycleNumber}-${input.turnId}-${input.dateKey}`;
}
