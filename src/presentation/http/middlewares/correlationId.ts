import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { z } from 'zod';

import {
  CORRELATION_ID_HEADER,
  runWithCorrelationId,
} from '../../../infrastructure/observability/requestContext';

const uuidSchema = z.uuid();

export function correlationIdMiddleware(): RequestHandler {
  return (request, response, next) => {
    const incoming = request.get(CORRELATION_ID_HEADER);
    const correlationId =
      incoming !== undefined && uuidSchema.safeParse(incoming).success ? incoming : randomUUID();

    response.setHeader(CORRELATION_ID_HEADER, correlationId);
    runWithCorrelationId(correlationId, next);
  };
}
