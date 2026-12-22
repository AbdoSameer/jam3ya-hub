import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/app';
import { createLogger } from '../../src/infrastructure/observability/logger';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KNOWN_CORRELATION_ID = '550e8400-e29b-41d4-a716-446655440000';

function buildApp(isDatabaseConnected = true) {
  return createApp({
    logger: createLogger({ silent: true }),
    isDatabaseConnected: () => isDatabaseConnected,
  });
}

describe('GET /health', () => {
  it('returns the service status and a correlation id header', async () => {
    const response = await request(buildApp()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['x-correlation-id']).toMatch(UUID_PATTERN);
  });

  it('echoes an incoming correlation id header', async () => {
    const response = await request(buildApp())
      .get('/health')
      .set('X-Correlation-ID', KNOWN_CORRELATION_ID);

    expect(response.headers['x-correlation-id']).toBe(KNOWN_CORRELATION_ID);
  });

  it('replaces an invalid incoming correlation id header', async () => {
    const response = await request(buildApp()).get('/health').set('X-Correlation-ID', 'not-a-uuid');

    expect(response.headers['x-correlation-id']).toMatch(UUID_PATTERN);
    expect(response.headers['x-correlation-id']).not.toBe('not-a-uuid');
  });

  it('does not advertise the Express framework', async () => {
    const response = await request(buildApp()).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});

describe('GET /ready', () => {
  it('returns ready when the database is connected', async () => {
    const response = await request(buildApp(true)).get('/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ready', checks: { database: 'up' } });
  });

  it('returns the standard error shape when the database is unavailable', async () => {
    const response = await request(buildApp(false))
      .get('/ready')
      .set('X-Correlation-ID', KNOWN_CORRELATION_ID);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service is not ready',
      correlationId: KNOWN_CORRELATION_ID,
    });
    expect(response.headers['x-correlation-id']).toBe(KNOWN_CORRELATION_ID);
  });
});

describe('unknown routes', () => {
  it('returns the standard not found error shape', async () => {
    const response = await request(buildApp()).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      code: 'NOT_FOUND',
      message: 'Route not found',
      correlationId: response.headers['x-correlation-id'],
    });
    expect(Object.keys(response.body).sort()).toEqual(['code', 'correlationId', 'message']);
  });
});
