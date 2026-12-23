export interface EventSubscription {
  close(): Promise<void>;
}

export interface EventBus {
  /**
   * Subscribes to an event channel. The returned subscription must be closed
   * when the consumer disconnects.
   */
  subscribe(channel: string, handler: (message: string) => void): Promise<EventSubscription>;
}
