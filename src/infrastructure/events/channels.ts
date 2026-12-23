export const CIRCLE_CHANNEL_PREFIX = 'jam3ya:circle:';

export function circleChannel(circleId: string): string {
  return `${CIRCLE_CHANNEL_PREFIX}${circleId}`;
}

export function circleIdFromChannel(channel: string): string | null {
  if (!channel.startsWith(CIRCLE_CHANNEL_PREFIX)) {
    return null;
  }
  const circleId = channel.slice(CIRCLE_CHANNEL_PREFIX.length);
  return circleId.length > 0 ? circleId : null;
}

export interface DomainEventEnvelope {
  readonly eventId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly correlationId: string;
}

export function circleIdFromPayload(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const circleId = (payload as { circleId?: unknown }).circleId;
  return typeof circleId === 'string' && circleId.length > 0 ? circleId : null;
}
