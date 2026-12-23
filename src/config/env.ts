import { z } from 'zod';

const PLACEHOLDER_PATTERN = /(change[-_ ]?me|your[-_ ]|placeholder|example\.com|<[^>]+>)/i;
const MONGODB_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/\S+$/;
const DEFAULT_JWT_SECRET = 'development-only-secret-change-this-32';
const URL_PATTERN = /^https?:\/\/[^\s,/?#]+$/i;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    MONGODB_URI: z
      .string()
      .trim()
      .min(1, 'is required')
      .refine((value) => MONGODB_URI_PATTERN.test(value), {
        message: 'must be a MongoDB connection string (mongodb:// or mongodb+srv://)',
      }),
    REDIS_URL: z
      .string()
      .url()
      .refine((value) => /^rediss?:\/\//i.test(value), {
        message: 'must use the redis:// or rediss:// protocol',
      })
      .default('redis://127.0.0.1:6379'),
    JWT_ACCESS_SECRET: z.string().min(32).default(DEFAULT_JWT_SECRET),
    CORS_ORIGIN: z
      .string()
      .trim()
      .min(1)
      .default('http://localhost:3000')
      .refine(
        (value) =>
          value
            .split(',')
            .map((origin) => origin.trim())
            .every((origin) => URL_PATTERN.test(origin)),
        { message: 'must be a comma-separated list of valid HTTP(S) origins' },
      ),
    TRUST_PROXY: z.string().trim().min(1).default('loopback'),
  })
  .superRefine((env, context) => {
    if (env.NODE_ENV !== 'production') {
      return;
    }
    if (PLACEHOLDER_PATTERN.test(env.MONGODB_URI)) {
      context.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'must not use a placeholder value in production',
      });
    }
    if (
      env.JWT_ACCESS_SECRET === DEFAULT_JWT_SECRET ||
      PLACEHOLDER_PATTERN.test(env.JWT_ACCESS_SECRET)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'must not use a default or placeholder value in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export interface EnvIssue {
  path: string;
  message: string;
}

export class EnvValidationError extends Error {
  readonly issues: EnvIssue[];

  constructor(issues: EnvIssue[]) {
    super(
      `Invalid environment configuration:\n${issues
        .map((issue) => `- ${issue.path}: ${issue.message}`)
        .join('\n')}`,
    );
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.') || '(root)',
        message: issue.message,
      })),
    );
  }

  return result.data;
}

export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export type TrustProxySetting = boolean | number | string;

export function parseTrustProxy(value: string | undefined): TrustProxySetting {
  if (value === undefined || value === 'false') {
    return false;
  }
  if (value === 'true') {
    return true;
  }
  const hops = Number(value);
  return Number.isInteger(hops) && hops >= 0 ? hops : value;
}
