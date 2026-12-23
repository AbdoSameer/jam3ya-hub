import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';

import { AppError, NotFoundError } from '../../../domain/errors/AppError';
import { serializeError, type Logger } from '../../../infrastructure/observability/logger';
import {
  CORRELATION_ID_HEADER,
  getCorrelationId,
} from '../../../infrastructure/observability/requestContext';

interface NormalizedError {
  statusCode: number;
  code: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeError(error: unknown): NormalizedError {
  if (error instanceof AppError) {
    return { statusCode: error.statusCode, code: error.code, message: error.message };
  }

  if (error instanceof ZodError) {
    return { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Request validation failed' };
  }

  if (isRecord(error) && error.name === 'ValidationError') {
    return { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Validation failed' };
  }

  if (isRecord(error) && error.name === 'CastError') {
    return { statusCode: 400, code: 'INVALID_INPUT', message: 'Invalid input' };
  }

  if (isRecord(error) && error.code === 11000) {
    return { statusCode: 409, code: 'CONFLICT', message: 'Resource already exists' };
  }

  if (isRecord(error) && error.type === 'entity.parse.failed') {
    return { statusCode: 400, code: 'INVALID_JSON', message: 'Request body is not valid JSON' };
  }

  if (isRecord(error) && error.type === 'entity.too.large') {
    return { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' };
  }

  return { statusCode: 500, code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' };
}

function resolveCorrelationId(response: Response): string {
  const fromContext = getCorrelationId();
  if (fromContext !== undefined) {
    return fromContext;
  }

  const fromHeader = response.getHeader(CORRELATION_ID_HEADER);
  if (typeof fromHeader === 'string' && fromHeader.length > 0) {
    return fromHeader;
  }

  return randomUUID();
}

export function notFoundHandler(): RequestHandler {
  return (_request, _response, next) => {
    next(new NotFoundError('Route not found'));
  };
}

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    const correlationId = resolveCorrelationId(response);
    response.setHeader(CORRELATION_ID_HEADER, correlationId);

    const { statusCode, code, message } = normalizeError(error);
    const logContext = {
      statusCode,
      code,
      method: request.method,
      path: request.path,
    };

    if (statusCode >= 500) {
      logger.error('Request failed with server error', {
        ...logContext,
        error: serializeError(error),
      });
    } else {
      logger.warn('Request failed', logContext);
    }

    response.status(statusCode).json({ code, message, correlationId });
  };
}
