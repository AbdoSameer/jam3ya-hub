import { UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';

import type { SendPaymentReminderUseCase } from '../../application/use-cases/reminders/SendPaymentReminderUseCase';
import type { PlanCycleRemindersUseCase } from '../../application/use-cases/reminders/PlanCycleRemindersUseCase';
import { serializeError, type Logger } from '../observability/logger';
import { runWithCorrelationId } from '../observability/requestContext';
import { JOB_NAMES, QUEUE_NAMES, type ReminderJobData, type ReminderJobName } from './jobNames';

export interface ReminderWorkerDependencies {
  connection: ConnectionOptions;
  planUseCase: Pick<PlanCycleRemindersUseCase, 'execute'>;
  sendUseCase: Pick<SendPaymentReminderUseCase, 'execute'>;
  logger: Logger;
  concurrency?: number;
  autorun?: boolean;
}

export type ReminderWorker = Worker<ReminderJobData, unknown, ReminderJobName>;

export function createReminderWorker(deps: ReminderWorkerDependencies): ReminderWorker {
  const worker = new Worker<ReminderJobData, unknown, ReminderJobName>(
    QUEUE_NAMES.reminders,
    async (job) => {
      return runWithCorrelationId(job.data.correlationId || 'system', () => {
        if (job.name === JOB_NAMES.planCycleReminders) {
          return deps.planUseCase.execute({ circleId: job.data.circleId });
        }
        if (job.name === JOB_NAMES.sendPaymentReminder) {
          const data = job.data as Extract<ReminderJobData, { turnId: string }>;
          return deps.sendUseCase.execute({
            circleId: data.circleId,
            cycleNumber: data.cycleNumber,
            turnId: data.turnId,
          });
        }
        throw new UnrecoverableError(`Unknown reminder job: ${String(job.name)}`);
      });
    },
    {
      connection: deps.connection,
      concurrency: deps.concurrency ?? 5,
      ...(deps.autorun !== undefined ? { autorun: deps.autorun } : {}),
    },
  );

  worker.on('error', (error) => {
    deps.logger.error('Reminder worker error', { error: serializeError(error) });
  });

  return worker;
}
