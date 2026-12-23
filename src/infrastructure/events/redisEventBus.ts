import type { EventBus, EventSubscription } from '../../application/ports/EventBus';
import { serializeError, type Logger } from '../observability/logger';
import type { RedisClient } from '../redis/redisClient';

type MessageHandler = (message: string) => void;

interface ChannelSubscription {
  readonly handlers: Set<MessageHandler>;
  readonly ready: Promise<void>;
}

/**
 * Multiplexes per-circle channel subscriptions over one Redis subscriber
 * connection. Each channel is subscribed once until its last handler leaves,
 * and concurrent subscribers share the in-flight subscribe so no stream opens
 * before its Pub/Sub subscription is active.
 */
export class RedisEventBus implements EventBus {
  private readonly channels = new Map<string, ChannelSubscription>();

  constructor(
    private readonly subscriber: RedisClient,
    private readonly logger: Logger,
  ) {
    this.subscriber.on('message', (channel, message) => {
      const channelSubscription = this.channels.get(channel);
      if (!channelSubscription) {
        return;
      }
      for (const handler of channelSubscription.handlers) {
        try {
          handler(message);
        } catch (error) {
          this.logger.warn('Event bus handler failed', { error: serializeError(error) });
        }
      }
    });
  }

  async subscribe(channel: string, handler: MessageHandler): Promise<EventSubscription> {
    let channelSubscription = this.channels.get(channel);
    if (!channelSubscription) {
      const handlers = new Set<MessageHandler>();
      const ready = this.subscriber.subscribe(channel).then(() => undefined);
      // Callers await `ready`; this prevents a spurious unhandled rejection when
      // every waiter has already detached or no caller is left.
      void ready.catch(() => undefined);
      channelSubscription = { handlers, ready };
      this.channels.set(channel, channelSubscription);
    }

    const state = channelSubscription;
    state.handlers.add(handler);
    try {
      await state.ready;
    } catch (error) {
      state.handlers.delete(handler);
      if (state.handlers.size === 0 && this.channels.get(channel) === state) {
        this.channels.delete(channel);
      }
      throw error;
    }

    let closed = false;
    return {
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        const current = this.channels.get(channel);
        if (!current) {
          return;
        }
        current.handlers.delete(handler);
        if (current.handlers.size === 0) {
          this.channels.delete(channel);
          try {
            await current.ready.catch(() => undefined);
            // A new subscriber may have recreated the channel while the old
            // subscription was finishing; keep its subscription intact.
            if (this.channels.has(channel)) {
              return;
            }
            await this.subscriber.unsubscribe(channel);
          } catch (error) {
            this.logger.warn('Failed to unsubscribe from Redis channel', {
              channel,
              error: serializeError(error),
            });
          }
        }
      },
    };
  }
}
