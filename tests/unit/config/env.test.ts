import { describe, expect, it } from 'vitest';

import { EnvValidationError, loadEnv, type EnvIssue } from '../../../src/config/env';

const VALID_URI = 'mongodb://127.0.0.1:27017/jam3ya_hub';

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
    });
  });

  it('accepts explicit valid values including Atlas SRV URIs', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      MONGODB_URI: 'mongodb+srv://cluster0.abcde.mongodb.net/jam3ya_hub',
    });

    expect(env).toEqual({
      NODE_ENV: 'production',
      PORT: 8080,
      MONGODB_URI: 'mongodb+srv://cluster0.abcde.mongodb.net/jam3ya_hub',
      REDIS_URL: 'redis://127.0.0.1:6379',
      JWT_ACCESS_SECRET: 'development-only-secret-change-this-32',
      CORS_ORIGIN: 'http://localhost:3000',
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

  it('rejects known placeholder values in production without printing the URI', () => {
    const error = captureEnvError({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://change-me:super-secret@cluster.example.com/jam3ya_hub',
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
});
