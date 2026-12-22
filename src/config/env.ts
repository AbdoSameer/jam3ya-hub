import { z } from 'zod';

const PLACEHOLDER_PATTERN = /(change[-_ ]?me|your[-_ ]|placeholder|example\.com|<[^>]+>)/i;
const MONGODB_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/\S+$/;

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
    REDIS_URL: z.string().url().default('redis://127.0.0.1:6379'),
    JWT_ACCESS_SECRET: z.string().min(32).default('development-only-secret-change-this-32'),
    CORS_ORIGIN: z.string().url().default('http://localhost:3000'),
  })
  .superRefine((env, context) => {
    if (env.NODE_ENV === 'production' && PLACEHOLDER_PATTERN.test(env.MONGODB_URI)) {
      context.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'must not use a placeholder value in production',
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
