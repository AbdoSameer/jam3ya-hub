import type { RequestHandler } from 'express';
import morgan from 'morgan';

import type { Logger } from './logger';
import { CORRELATION_ID_HEADER } from './requestContext';

morgan.token('correlationId', (_request, response) => {
  const value = response.getHeader(CORRELATION_ID_HEADER);
  return typeof value === 'string' ? value : '-';
});

const HTTP_LOG_FORMAT =
  ':method :url :status :response-time ms - :res[content-length] - :correlationId';

export function createHttpLogger(logger: Logger): RequestHandler {
  return morgan(HTTP_LOG_FORMAT, {
    stream: {
      write: (message: string) => {
        logger.info(message.trim(), { source: 'http' });
      },
    },
  });
}
