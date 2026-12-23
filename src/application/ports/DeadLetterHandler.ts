export interface DeadLetterEntry {
  readonly id: string;
  readonly name: string;
  readonly originalQueue: string;
  readonly originalJobId: string | null;
  readonly data: unknown;
  readonly attemptsMade: number;
  readonly failedReason: string;
  readonly failedAt: string;
  readonly replayedAt: string | null;
}

export interface DeadLetterReplayResult {
  readonly replayed: boolean;
  readonly alreadyReplayed: boolean;
  readonly dlqJobId: string;
  readonly replayJobId: string | null;
}

export interface DeadLetterHandler {
  list(): Promise<DeadLetterEntry[]>;
  /**
   * Replays a dead-letter job back to its original queue. Authorization is
   * checked by the use case; this adapter records the audit log entry.
   */
  replay(dlqJobId: string, actorId: string): Promise<DeadLetterReplayResult>;
}
