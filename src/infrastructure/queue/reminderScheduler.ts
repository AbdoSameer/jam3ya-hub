import type { Queue } from 'bullmq';

import type { CircleRepository } from '../../application/ports/repositories/CircleRepository';
import type { Logger } from '../observability/logger';
import {
  JOB_NAMES,
  REMINDER_SCHEDULER_PREFIX,
  reminderSchedulerId,
  type ReminderJobData,
  type ReminderJobName,
} from './jobNames';
import { buildJobOptions } from './queueOptions';

export const DEFAULT_REMINDER_CRON_PATTERN = '0 9 * * *';
export const DEFAULT_REMINDER_TIMEZONE = 'Africa/Cairo';

export interface ReminderSchedulerDependencies {
  queue: Queue<ReminderJobData, unknown, ReminderJobName>;
  circles: CircleRepository;
  logger: Logger;
  pattern?: string;
  timezone?: string;
  backoffDelayMs?: number;
}

/**
 * Keeps one BullMQ job scheduler per active circle with reminders enabled.
 * Uses upsertJobScheduler (BullMQ 6 removed the legacy repeatable job API) and
 * removes stale schedulers when circles complete or disable reminders.
 */
export class ReminderScheduler {
  constructor(private readonly deps: ReminderSchedulerDependencies) {}

  async sync(): Promise<{ upserted: number; removed: number }> {
    const pattern = this.deps.pattern ?? DEFAULT_REMINDER_CRON_PATTERN;
    const timezone = this.deps.timezone ?? DEFAULT_REMINDER_TIMEZONE;
    const circles = await this.deps.circles.findActiveWithRemindersEnabled();
    const desired = new Set(circles.map((circle) => reminderSchedulerId(circle.id)));

    for (const circle of circles) {
      await this.deps.queue.upsertJobScheduler(
        reminderSchedulerId(circle.id) as ReminderJobName,
        { pattern, tz: timezone },
        {
          name: JOB_NAMES.planCycleReminders,
          data: { circleId: circle.id, correlationId: 'system' },
          opts: buildJobOptions({
            ...(this.deps.backoffDelayMs !== undefined
              ? { backoffDelayMs: this.deps.backoffDelayMs }
              : {}),
          }),
        },
      );
    }

    let removed = 0;
    const schedulers = await this.deps.queue.getJobSchedulers(0, -1, true);
    for (const scheduler of schedulers) {
      // BullMQ's JobSchedulerJson exposes the scheduler id as `key`.
      const schedulerId = scheduler.key;
      if (
        typeof schedulerId === 'string' &&
        schedulerId.startsWith(REMINDER_SCHEDULER_PREFIX) &&
        !desired.has(schedulerId) &&
        (await this.deps.queue.removeJobScheduler(schedulerId))
      ) {
        removed += 1;
      }
    }

    if (circles.length > 0 || removed > 0) {
      this.deps.logger.info('Reminder schedulers synced', {
        upserted: circles.length,
        removed,
      });
    }
    return { upserted: circles.length, removed };
  }
}
