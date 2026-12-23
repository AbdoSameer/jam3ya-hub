export interface ReminderJobInput {
  readonly circleId: string;
  readonly cycleNumber: number;
  readonly turnId: string;
  readonly dateKey: string;
}

export interface ReminderQueuePort {
  /**
   * Enqueues one reminder for a share. Implementations must use a
   * deterministic job id so retries and re-planning never duplicate the job.
   */
  enqueueReminder(input: ReminderJobInput): Promise<void>;
}
