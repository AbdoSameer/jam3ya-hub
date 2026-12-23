import type { JobsOptions } from 'bullmq';

export const DEFAULT_JOB_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_DELAY_MS = 60_000;
export const DEFAULT_BACKOFF_JITTER = 0.2;

export interface BuildJobOptionsInput {
  jobId?: string;
  backoffDelayMs?: number;
  attempts?: number;
  delay?: number;
}

/**
 * Shared job options: five attempts with exponential backoff and jitter, and
 * failed jobs kept in the source queue until the DLQ copy succeeds.
 */
export function buildJobOptions(input: BuildJobOptionsInput = {}): JobsOptions {
  const options: JobsOptions = {
    attempts: input.attempts ?? DEFAULT_JOB_ATTEMPTS,
    backoff: {
      type: 'exponential',
      delay: input.backoffDelayMs ?? DEFAULT_BACKOFF_DELAY_MS,
      jitter: DEFAULT_BACKOFF_JITTER,
    },
    removeOnComplete: { count: 1000 },
    removeOnFail: false,
  };
  if (input.jobId !== undefined) {
    options.jobId = input.jobId;
  }
  if (input.delay !== undefined) {
    options.delay = input.delay;
  }
  return options;
}
