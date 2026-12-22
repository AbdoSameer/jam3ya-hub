import { describe, expect, it } from 'vitest';

import { serializeError } from '../../../src/infrastructure/observability/logger';
import { runWithCorrelationId } from '../../../src/infrastructure/observability/requestContext';
import { createTestLogger } from '../../helpers/testLogger';

describe('createLogger', () => {
  it('writes structured JSON with service name, timestamp and correlation id', () => {
    const { logger, entries } = createTestLogger();

    runWithCorrelationId('5f0c9f3e-8a5a-4a3e-9f3e-1b2c3d4e5f60', () => {
      logger.info('circle loaded', { circleId: 'c1' });
    });

    const [entry] = entries();
    expect(entry).toMatchObject({
      level: 'info',
      message: 'circle loaded',
      service: 'jam3ya-hub',
      correlationId: '5f0c9f3e-8a5a-4a3e-9f3e-1b2c3d4e5f60',
      circleId: 'c1',
    });
    expect(typeof entry?.timestamp).toBe('string');
  });

  it('redacts sensitive fields recursively and keeps safe fields', () => {
    const { logger, entries } = createTestLogger();

    logger.info('user loaded', {
      user: {
        email: 'member@example.com',
        password: 'secret-password',
        passwordHash: 'hash-value',
        refreshToken: 'refresh-value',
      },
      headers: {
        authorization: 'Bearer abc.def.ghi',
        cookie: 'sid=cookie-value',
        'x-request-id': 'req-1',
      },
    });

    const [entry] = entries();
    expect(entry?.user).toEqual({
      email: 'member@example.com',
      password: '[REDACTED]',
      passwordHash: '[REDACTED]',
      refreshToken: '[REDACTED]',
    });
    expect(entry?.headers).toEqual({
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      'x-request-id': 'req-1',
    });
    expect(JSON.stringify(entry)).not.toContain('secret-password');
    expect(JSON.stringify(entry)).not.toContain('cookie-value');
  });

  it('redacts credentials embedded in log messages', () => {
    const { logger, entries } = createTestLogger();

    logger.warn(
      'failed mongodb+srv://admin:db-password@cluster.example.com/db ' +
        'Authorization: Bearer token-value password=query-password token=abc123',
    );

    const [entry] = entries();
    const message = String(entry?.message);
    expect(message).toContain('mongodb+srv://[REDACTED]@cluster.example.com/db');
    expect(message).toContain('Bearer [REDACTED]');
    expect(message).toContain('password=[REDACTED]');
    expect(message).toContain('token=[REDACTED]');
    expect(message).not.toContain('db-password');
    expect(message).not.toContain('token-value');
    expect(message).not.toContain('query-password');
    expect(message).not.toContain('abc123');
  });

  it('handles circular metadata without throwing', () => {
    const { logger, entries } = createTestLogger();
    const metadata: Record<string, unknown> = { name: 'circle' };
    metadata.self = metadata;

    logger.info('circular metadata', metadata);

    const [entry] = entries();
    expect(entry?.name).toBe('circle');
    expect(JSON.stringify(entry)).toContain('[Circular]');
  });
});

describe('serializeError', () => {
  it('keeps name, message, stack, code and cause for Error instances', () => {
    const cause = Object.assign(new Error('root cause'), { code: 'ECONNRESET' });
    const error = Object.assign(new TypeError('outer failure', { cause }), { code: 42 });

    const serialized = serializeError(error);

    expect(serialized).toMatchObject({
      name: 'TypeError',
      message: 'outer failure',
      code: 42,
      cause: { name: 'Error', message: 'root cause', code: 'ECONNRESET' },
    });
    expect(typeof serialized.stack).toBe('string');
  });

  it('wraps non-Error values', () => {
    expect(serializeError('boom')).toEqual({ value: 'boom' });
  });
});
