import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthenticatedError,
  UnprocessableEntityError,
} from '../../src/domain/errors/AppError';
import { createLogger } from '../../src/infrastructure/observability/logger';
import { correlationIdMiddleware } from '../../src/presentation/http/middlewares/correlationId';
import { createErrorHandler } from '../../src/presentation/http/middlewares/errorHandler';
import { createTestLogger, type CapturingLogger } from '../helpers/testLogger';

const KNOWN_CORRELATION_ID = '550e8400-e29b-41d4-a716-446655440000';

function buildErrorApp(logger = createLogger({ silent: true })) {
  const app = express();
  app.use(correlationIdMiddleware());

  app.get('/bad-request', (_request, _response, next) => {
    next(new BadRequestError('Invalid circle id'));
  });
  app.get('/unauthenticated', (_request, _response, next) => {
    next(new UnauthenticatedError());
  });
  app.get('/forbidden', (_request, _response, next) => {
    next(new ForbiddenError());
  });
  app.get('/not-found', (_request, _response, next) => {
    next(new NotFoundError('Circle not found'));
  });
  app.get('/conflict', (_request, _response, next) => {
    next(new ConflictError('Turn already exists'));
  });
  app.get('/unprocessable', (_request, _response, next) => {
    next(new UnprocessableEntityError('Idempotency key reuse mismatch'));
  });
  app.get('/too-many', (_request, _response, next) => {
    next(new TooManyRequestsError());
  });
  app.get('/internal', (_request, _response, next) => {
    next(new InternalServerError());
  });
  app.get('/service-unavailable', (_request, _response, next) => {
    next(new ServiceUnavailableError('Service is not ready'));
  });
  app.get('/zod-error', (_request, _response, next) => {
    const result = z.object({ email: z.email() }).safeParse({ email: 'not-an-email' });
    if (!result.success) {
      next(result.error);
    }
  });
  app.get('/mongo-validation', (_request, _response, next) => {
    next({ name: 'ValidationError', message: 'internal mongoose validation detail' });
  });
  app.get('/mongo-cast', (_request, _response, next) => {
    next({ name: 'CastError', message: 'Cast to ObjectId failed for value "x"' });
  });
  app.get('/duplicate-key', (_request, _response, next) => {
    next(Object.assign(new Error('E11000 duplicate key error'), { code: 11000 }));
  });
  app.get('/invalid-json', (_request, _response, next) => {
    next(
      Object.assign(new SyntaxError('Unexpected token in JSON'), { type: 'entity.parse.failed' }),
    );
  });
  app.get('/unexpected', () => {
    throw new Error('connect failed for mongodb://admin:hunter2@db.example.com/prod');
  });

  app.use(createErrorHandler(logger));
  return app;
}

describe('global error handler', () => {
  it.each([
    ['/bad-request', 400, 'BAD_REQUEST', 'Invalid circle id'],
    ['/unauthenticated', 401, 'UNAUTHENTICATED', 'Authentication is required'],
    ['/forbidden', 403, 'FORBIDDEN', 'Access is forbidden'],
    ['/not-found', 404, 'NOT_FOUND', 'Circle not found'],
    ['/conflict', 409, 'CONFLICT', 'Turn already exists'],
    ['/unprocessable', 422, 'UNPROCESSABLE_ENTITY', 'Idempotency key reuse mismatch'],
    ['/too-many', 429, 'TOO_MANY_REQUESTS', 'Too many requests'],
    ['/internal', 500, 'INTERNAL_ERROR', 'An unexpected error occurred'],
    ['/service-unavailable', 503, 'SERVICE_UNAVAILABLE', 'Service is not ready'],
  ])('maps %s to %i %s', async (path, expectedStatus, expectedCode, expectedMessage) => {
    const response = await request(buildErrorApp()).get(path);

    expect(response.status).toBe(expectedStatus);
    expect(response.body).toEqual({
      code: expectedCode,
      message: expectedMessage,
      correlationId: response.headers['x-correlation-id'],
    });
    expect(Object.keys(response.body).sort()).toEqual(['code', 'correlationId', 'message']);
  });

  it('uses the correlation id from the request context', async () => {
    const response = await request(buildErrorApp())
      .get('/not-found')
      .set('X-Correlation-ID', KNOWN_CORRELATION_ID);

    expect(response.status).toBe(404);
    expect(response.body.correlationId).toBe(KNOWN_CORRELATION_ID);
    expect(response.headers['x-correlation-id']).toBe(KNOWN_CORRELATION_ID);
  });

  it('maps Zod errors to a 400 without leaking validation details', async () => {
    const response = await request(buildErrorApp()).get('/zod-error');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      correlationId: response.headers['x-correlation-id'],
    });
    expect(JSON.stringify(response.body)).not.toContain('not-an-email');
  });

  it('maps Mongoose validation, cast and duplicate key errors without leaking details', async () => {
    const app = buildErrorApp();

    const validation = await request(app).get('/mongo-validation');
    expect(validation.status).toBe(400);
    expect(validation.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(validation.body)).not.toContain('internal mongoose validation detail');

    const cast = await request(app).get('/mongo-cast');
    expect(cast.status).toBe(400);
    expect(cast.body.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(cast.body)).not.toContain('ObjectId');

    const duplicate = await request(app).get('/duplicate-key');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('CONFLICT');
    expect(JSON.stringify(duplicate.body)).not.toContain('E11000');
  });

  it('maps malformed JSON bodies to a 400', async () => {
    const response = await request(buildErrorApp()).get('/invalid-json');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: 'INVALID_JSON',
      message: 'Request body is not valid JSON',
      correlationId: response.headers['x-correlation-id'],
    });
  });

  it('maps unknown errors to a generic 500 and logs redacted details', async () => {
    const captured: CapturingLogger = createTestLogger();
    const response = await request(buildErrorApp(captured.logger)).get('/unexpected');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      correlationId: response.headers['x-correlation-id'],
    });
    expect(JSON.stringify(response.body)).not.toContain('hunter2');
    expect(JSON.stringify(response.body)).not.toContain('stack');

    const errorEntry = captured
      .entries()
      .find(
        (entry) => entry.level === 'error' && entry.message === 'Request failed with server error',
      );
    expect(errorEntry).toBeDefined();
    expect(errorEntry?.statusCode).toBe(500);
    expect(errorEntry?.error).toMatchObject({
      name: 'Error',
      message: 'connect failed for mongodb://[REDACTED]@db.example.com/prod',
    });
    expect(JSON.stringify(errorEntry)).not.toContain('hunter2');
  });

  it('logs client errors at warn level', async () => {
    const captured: CapturingLogger = createTestLogger();
    await request(buildErrorApp(captured.logger)).get('/not-found');

    expect(captured.entries()).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'Request failed',
        statusCode: 404,
        code: 'NOT_FOUND',
        method: 'GET',
        path: '/not-found',
      }),
    );
  });
});
