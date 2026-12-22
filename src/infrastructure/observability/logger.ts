import winston from 'winston';

import { redactSensitive } from './redact';
import { getCorrelationId } from './requestContext';

export type Logger = winston.Logger;

export interface LoggerOptions {
  level?: string;
  silent?: boolean;
  transports?: winston.LoggerOptions['transports'];
}

const addCorrelationId = winston.format((info) => {
  const correlationId = getCorrelationId();

  if (correlationId !== undefined) {
    info.correlationId = correlationId;
  }

  return info;
});

export function createLogger(options: LoggerOptions = {}): Logger {
  return winston.createLogger({
    level: options.level ?? 'info',
    silent: options.silent ?? false,
    defaultMeta: { service: 'jam3ya-hub' },
    format: winston.format.combine(
      winston.format.errors({ stack: true }),
      winston.format.timestamp(),
      addCorrelationId(),
      redactSensitive(),
      winston.format.json(),
    ),
    transports: options.transports ?? [new winston.transports.Console()],
  });
}

export function serializeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { value: error };
  }

  const details: Record<string, unknown> = {
    name: error.name,
    message: error.message,
  };

  if (error.stack !== undefined) {
    details.stack = error.stack;
  }

  if ('code' in error && (typeof error.code === 'string' || typeof error.code === 'number')) {
    details.code = error.code;
  }

  if (error.cause !== undefined) {
    details.cause = serializeError(error.cause);
  }

  return details;
}
