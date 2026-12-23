export interface IdempotencyLock {
  /**
   * Acquires an in-flight key. Returns a release token, or `null` when another
   * request already holds the key. Throws a 503 AppError when Redis is down.
   */
  acquire(key: string, ttlMs: number): Promise<string | null>;
  release(key: string, token: string): Promise<void>;
}
