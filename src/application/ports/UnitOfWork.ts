export interface UnitOfWork {
  /**
   * Runs the callback inside a database transaction. The callback may be
   * retried after a transient conflict, so it must not perform external side
   * effects. Nested calls join the active transaction.
   */
  runInTransaction<T>(work: () => Promise<T>): Promise<T>;
}
