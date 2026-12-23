import type { Job, Queue, Worker } from 'bullmq';

import type {
  DeadLetterEntry,
  DeadLetterHandler,
  DeadLetterReplayResult,
} from '../../application/ports/DeadLetterHandler';
import type { Clock } from '../../application/ports/Clock';
import { InternalServerError, NotFoundError } from '../../domain/errors/AppError';
import { serializeError, type Logger } from '../observability/logger';
import { buildJobOptions } from './queueOptions';

export interface DeadLetterJobData {
  readonly originalQueue: string;
  readonly originalJobId: string;
  readonly originalName: string;
  readonly data: unknown;
  readonly attemptsMade: number;
  readonly failedReason: string;
  readonly failedAt: string;
  readonly replayedAt: string | null;
}

export function deadLetterJobId(originalQueue: string, originalJobId: string): string {
  return `dlq-${originalQueue}-${originalJobId.replace(/:/g, '-')}`;
}

export function replayJobId(dlqJobId: string): string {
  return `replay-${dlqJobId}`;
}

export interface DeadLetterServiceDependencies {
  dlqQueue: Queue<DeadLetterJobData, unknown, string>;
  sourceQueues: Readonly<Record<string, Queue>>;
  clock: Clock;
  logger: Logger;
  backoffDelayMs?: number;
}

/**
 * BullMQ has no built-in dead letter queue. Final failures are copied to a
 * dedicated queue with a deterministic job id; the failed job stays in its
 * source queue until the copy succeeds. A periodic sweep retries copies missed
 * because of a crash or transient Redis failure. Replay is idempotent and
 * audited through the application logger.
 */
export class DeadLetterService implements DeadLetterHandler {
  constructor(private readonly deps: DeadLetterServiceDependencies) {}

  wireWorker<DataType, ResultType, NameType extends string>(
    worker: Worker<DataType, ResultType, NameType>,
    sourceQueue: string,
  ): void {
    worker.on('failed', (job, error) => {
      if (!job) {
        return;
      }
      void this.handleFailedEvent(sourceQueue, job, error).catch((copyError: unknown) => {
        this.deps.logger.error('Failed to copy failed job to dead letter queue', {
          sourceQueue,
          jobId: job.id ?? null,
          jobName: job.name,
          error: serializeError(copyError),
        });
      });
    });
  }

  private async handleFailedEvent<DataType, ResultType, NameType extends string>(
    sourceQueue: string,
    job: Job<DataType, ResultType, NameType>,
    error: Error,
  ): Promise<void> {
    const state = await job.getState();
    if (state !== 'failed') {
      return;
    }
    const failedReason = job.failedReason || error.message || 'Unknown failure';
    await this.copyFailedJob(sourceQueue, job, failedReason);
  }

  private async copyFailedJob<DataType, ResultType, NameType extends string>(
    sourceQueue: string,
    job: Job<DataType, ResultType, NameType>,
    failedReason: string,
  ): Promise<void> {
    const originalJobId = job.id ?? `unknown-${job.name}`;
    const dlqId = deadLetterJobId(sourceQueue, originalJobId);
    const existing = await this.deps.dlqQueue.getJob(dlqId);
    if (!existing) {
      const data: DeadLetterJobData = {
        originalQueue: sourceQueue,
        originalJobId,
        originalName: job.name,
        data: job.data,
        attemptsMade: job.attemptsMade,
        failedReason,
        failedAt: this.deps.clock.now().toISOString(),
        replayedAt: null,
      };
      await this.deps.dlqQueue.add(job.name, data, {
        jobId: dlqId,
        removeOnComplete: false,
        removeOnFail: false,
      });
      this.deps.logger.warn('Job moved to dead letter queue', {
        sourceQueue,
        originalJobId,
        jobName: job.name,
        dlqJobId: dlqId,
        attemptsMade: job.attemptsMade,
      });
    }

    try {
      await job.remove();
    } catch (error) {
      this.deps.logger.warn('Failed to remove failed job after dead letter copy', {
        sourceQueue,
        originalJobId,
        dlqJobId: dlqId,
        error: serializeError(error),
      });
    }
  }

  /**
   * Retries any final failed jobs still present in source queues, covering a
   * crash between the worker failure and the DLQ copy or a failed copy attempt.
   */
  async sweepFailedJobs(): Promise<number> {
    let copied = 0;
    for (const [sourceQueue, queue] of Object.entries(this.deps.sourceQueues)) {
      let failedJobs: Job[];
      try {
        failedJobs = await queue.getFailed(0, -1);
      } catch (error) {
        this.deps.logger.warn('Failed to list failed jobs for dead letter sweep', {
          sourceQueue,
          error: serializeError(error),
        });
        continue;
      }
      for (const job of failedJobs) {
        try {
          const state = await job.getState();
          if (state !== 'failed') {
            continue;
          }
          await this.copyFailedJob(sourceQueue, job, job.failedReason || 'Unknown failure');
          copied += 1;
        } catch (error) {
          this.deps.logger.warn('Dead letter sweep could not copy failed job', {
            sourceQueue,
            jobId: job.id ?? null,
            jobName: job.name,
            error: serializeError(error),
          });
        }
      }
    }
    return copied;
  }

  async list(): Promise<DeadLetterEntry[]> {
    const jobs = await this.deps.dlqQueue.getJobs(
      ['waiting', 'delayed', 'prioritized'],
      0,
      -1,
      true,
    );
    return jobs.map((job) => {
      const data = job.data;
      return {
        id: job.id ?? deadLetterJobId(data.originalQueue, data.originalJobId),
        name: job.name,
        originalQueue: data.originalQueue,
        originalJobId: data.originalJobId ?? null,
        data: data.data,
        attemptsMade: data.attemptsMade,
        failedReason: data.failedReason,
        failedAt: data.failedAt,
        replayedAt: data.replayedAt ?? null,
      };
    });
  }

  async replay(dlqJobId: string, actorId: string): Promise<DeadLetterReplayResult> {
    const job = await this.deps.dlqQueue.getJob(dlqJobId);
    if (!job) {
      throw new NotFoundError('Dead letter job not found');
    }

    const data = job.data;
    const queue = this.deps.sourceQueues[data.originalQueue];
    if (!queue) {
      throw new InternalServerError('Original queue is not configured for replay');
    }

    const replayId = replayJobId(dlqJobId);
    const existingReplay = await queue.getJob(replayId);
    const alreadyReplayed = data.replayedAt !== null && data.replayedAt !== undefined;
    const replayAlreadyExists = existingReplay !== undefined;

    if (!alreadyReplayed && !replayAlreadyExists) {
      await queue.add(
        data.originalName,
        data.data,
        buildJobOptions({
          jobId: replayId,
          ...(this.deps.backoffDelayMs !== undefined
            ? { backoffDelayMs: this.deps.backoffDelayMs }
            : {}),
        }),
      );
    }

    if (!alreadyReplayed) {
      const replayedAt = this.deps.clock.now().toISOString();
      await job.updateData({ ...data, replayedAt });
    }

    const skipped = alreadyReplayed || replayAlreadyExists;
    this.deps.logger.info(skipped ? 'Dead letter replay skipped' : 'Dead letter replayed', {
      actorId,
      dlqJobId,
      originalQueue: data.originalQueue,
      originalJobId: data.originalJobId,
      replayJobId: replayId,
      alreadyReplayed: skipped,
    });

    return {
      replayed: !skipped,
      alreadyReplayed: skipped,
      dlqJobId,
      replayJobId: replayId,
    };
  }
}
