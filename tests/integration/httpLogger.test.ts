import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/app';
import { createTestLogger } from '../helpers/testLogger';

const KNOWN_CORRELATION_ID = '550e8400-e29b-41d4-a716-446655440000';

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('HTTP request logging', () => {
  it('logs method, path, status and correlation id after the response', async () => {
    const { logger, entries } = createTestLogger();
    const app = createApp({ logger, isDatabaseConnected: () => true });

    const response = await request(app)
      .get('/health')
      .set('X-Correlation-ID', KNOWN_CORRELATION_ID);

    expect(response.status).toBe(200);
    await waitFor(() => entries().some((entry) => entry.source === 'http'));

    const httpEntry = entries().find((entry) => entry.source === 'http');
    expect(httpEntry).toMatchObject({ level: 'info', source: 'http' });
    expect(String(httpEntry?.message)).toContain('GET /health 200');
    expect(String(httpEntry?.message)).toContain(KNOWN_CORRELATION_ID);
    expect(String(httpEntry?.message)).toContain('ms');
  });
});
