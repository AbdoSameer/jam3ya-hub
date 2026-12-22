import { Writable } from 'node:stream';
import winston from 'winston';

import { createLogger, type Logger } from '../../src/infrastructure/observability/logger';

export interface CapturingLogger {
  logger: Logger;
  entries: () => Array<Record<string, unknown>>;
}

export function createTestLogger(level = 'debug'): CapturingLogger {
  let buffer = '';
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      buffer += chunk.toString();
      callback();
    },
  });

  const logger = createLogger({
    level,
    transports: [new winston.transports.Stream({ stream })],
  });

  return {
    logger,
    entries: () =>
      buffer
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
