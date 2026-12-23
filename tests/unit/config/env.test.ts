import { describe, expect, it } from 'vitest';

import {
  EnvValidationError,
  loadEnv,
  parseCorsOrigins,
  parseTrustProxy,
  type EnvIssue,
} from '../../../src/config/env';

const VALID_URI = 'mongodb://127.0.0.1:27017/jam3ya_hub';
const VALID_SECRET = 'a-strong-random-production-secret-value-0123456789';

function captureEnvError(source: NodeJS.ProcessEnv): EnvValidationError {
  try {
    loadEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected loadEnv to reject the configuration');
}

function pathsOf(issues: EnvIssue[]): string[] {
  return issues.map((issue) => issue.path);
}

describe('loadEnv', () => {
  it('applies defaults and trims the MongoDB URI', () => {
    const env = loadEnv({ MONGODB_URI: `  ${VALID_URI}  ` });

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      MONGODB_URI: VALID_URI,
      REDIS_URL: 'redis://127.0.0.1:6379',
      JWT_ACCESS_SECRET: 'development-only-secret-change-this-32',
      CORS_ORIGIN: 'http://localhost:3000',
      TRUST_PROXY: 'loopback',
    });
  });

  it('accepts explicit valid values including Atlas SRV URIs and rediss URLs', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      MONGODB_URI: 'mongodb+srv://cluster0.abcde.mongodb.net/jam3ya_hub',
      REDIS_URL: 'rediss://redis.internal.example:6380/1',
      JWT_ACCESS_SECRET: VALID_SECRET,
      CORS_ORIGIN: 'https://app.example.com, https://admin.example.com',
      TRUST_PROXY: '1',
    });

    expect(env).toEqual({
      NODE_ENV: 'production',
      PORT: 8080,
      MONGODB_URI: 'mongodb+srv://cluster0.abcde.mongodb.net/jam3ya_hub',
      REDIS_URL: 'rediss://redis.internal.example:6380/1',
      JWT_ACCESS_SECRET: VALID_SECRET,
      CORS_ORIGIN: 'https://app.example.com, https://admin.example.com',
      TRUST_PROXY: '1',
    });
  });

  it('fails when MONGODB_URI is missing', () => {
    const error = captureEnvError({});

    expect(error).toBeInstanceOf(EnvValidationError);
    expect(error.issues).toEqual([
      expect.objectContaining({
        path: 'MONGODB_URI',
        message: expect.stringContaining('expected'),
      }),
    ]);
    expect(error.message).toContain('Invalid environment configuration');
    expect(error.message).toContain('- MONGODB_URI:');
  });

  it('rejects URIs that are not MongoDB connection strings without echoing them', () => {
    const error = captureEnvError({ MONGODB_URI: 'http://user:top-secret@example.test/db' });

    expect(pathsOf(error.issues)).toEqual(['MONGODB_URI']);
    expect(error.message).toContain('MongoDB connection string');
    expect(error.message).not.toContain('top-secret');
  });

  it.each(['0', '65536', 'abc', '3000.5', ''])('rejects invalid PORT value %j', (port) => {
    const error = captureEnvError({ MONGODB_URI: VALID_URI, PORT: port });

    expect(pathsOf(error.issues)).toEqual(['PORT']);
  });

  it('rejects unknown NODE_ENV values', () => {
    const error = captureEnvError({ MONGODB_URI: VALID_URI, NODE_ENV: 'staging' });

    expect(pathsOf(error.issues)).toEqual(['NODE_ENV']);
  });

  it('rejects known placeholder MongoDB URIs in production without printing the URI', () => {
    const error = captureEnvError({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://change-me:super-secret@cluster.example.com/jam3ya_hub',
      JWT_ACCESS_SECRET: VALID_SECRET,
    });

    expect(error.issues).toEqual([
      {
        path: 'MONGODB_URI',
        message: 'must not use a placeholder value in production',
      },
    ]);
    expect(error.message).not.toContain('change-me');
    expect(error.message).not.toContain('super-secret');
  });

  it('allows the same placeholder-looking URI outside production', () => {
    const env = loadEnv({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/example',
    });

    expect(env.MONGODB_URI).toBe('mongodb://127.0.0.1:27017/example');
  });

  it('rejects the default or placeholder JWT secret in production without printing it', () => {
    const defaultSecret = captureEnvError({
      NODE_ENV: 'production',
      MONGODB_URI: VALID_URI,
    });
    expect(defaultSecret.issues).toEqual([
      {
        path: 'JWT_ACCESS_SECRET',
        message: 'must not use a default or placeholder value in production',
      },
    ]);
    expect(defaultSecret.message).not.toContain('development-only-secret');

    const placeholderSecret = captureEnvError({
      NODE_ENV: 'production',
      MONGODB_URI: VALID_URI,
      JWT_ACCESS_SECRET: 'change-me-super-secret-value-that-is-long-enough',
    });
    expect(placeholderSecret.issues).toEqual([
      {
        path: 'JWT_ACCESS_SECRET',
        message: 'must not use a default or placeholder value in production',
      },
    ]);
    expect(placeholderSecret.message).not.toContain('super-secret');
  });

  it('rejects a short JWT secret outside production too', () => {
    const error = captureEnvError({ MONGODB_URI: VALID_URI, JWT_ACCESS_SECRET: 'too-short' });

    expect(pathsOf(error.issues)).toEqual(['JWT_ACCESS_SECRET']);
  });

  it.each(['http://127.0.0.1:6379', 'not-a-url', ''])(
    'rejects invalid REDIS_URL value %j',
    (redisUrl) => {
      const error = captureEnvError({ MONGODB_URI: VALID_URI, REDIS_URL: redisUrl });

      expect([...new Set(pathsOf(error.issues))]).toEqual(['REDIS_URL']);
    },
  );

  it.each(['not-an-origin', 'ftp://example.com', 'https://example.com/path', ''])(
    'rejects invalid CORS_ORIGIN value %j',
    (corsOrigin) => {
      const error = captureEnvError({ MONGODB_URI: VALID_URI, CORS_ORIGIN: corsOrigin });

      expect([...new Set(pathsOf(error.issues))]).toEqual(['CORS_ORIGIN']);
    },
  );

  it('rejects an empty TRUST_PROXY setting', () => {
    const error = captureEnvError({ MONGODB_URI: VALID_URI, TRUST_PROXY: '  ' });

    expect(pathsOf(error.issues)).toEqual(['TRUST_PROXY']);
  });
});

describe('parseCorsOrigins', () => {
  it('splits, trims and drops empty entries', () => {
    expect(parseCorsOrigins(' https://a.example , ,http://localhost:3000 ')).toEqual([
      'https://a.example',
      'http://localhost:3000',
    ]);
  });

  it('falls back to the local development origin when unset', () => {
    expect(parseCorsOrigins(undefined)).toEqual(['http://localhost:3000']);
  });
});

describe('parseTrustProxy', () => {
  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
    ['0', 0],
    ['2', 2],
    ['loopback', 'loopback'],
    ['10.0.0.0/8, loopback', '10.0.0.0/8, loopback'],
  ])('parses %j as %j', (value, expected) => {
    expect(parseTrustProxy(value)).toEqual(expected);
  });
});
