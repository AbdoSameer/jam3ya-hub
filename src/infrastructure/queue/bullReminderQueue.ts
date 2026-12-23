import type { Queue } from 'bullmq';

import type { ReminderJobInput, ReminderQueuePort } from '../../application/ports/ReminderQueue';
import { getCorrelationId } from '../observability/requestContext';
import { JOB_NAMES, reminderJobId, type ReminderJobData, type ReminderJobName } from './jobNames';
import { buildJobOptions } from './queueOptions';

export class BullReminderQueue implements ReminderQueuePort {
  constructor(
    private readonly queue: Queue<ReminderJobData, unknown, ReminderJobName>,
    private readonly backoffDelayMs?: number,
  ) {}

  async enqueueReminder(input: ReminderJobInput): Promise<void> {
    await this.queue.add(
      JOB_NAMES.sendPaymentReminder,
      {
        circleId: input.circleId,
        cycleNumber: input.cycleNumber,
        turnId: input.turnId,
        dateKey: input.dateKey,
        correlationId: getCorrelationId() ?? 'system',
      },
      buildJobOptions({
        jobId: reminderJobId(input),
        ...(this.backoffDelayMs !== undefined ? { backoffDelayMs: this.backoffDelayMs } : {}),
      }),
    );
  }
}
