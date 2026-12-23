import cors from 'cors';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { parseCorsOrigins, parseTrustProxy, type Env } from './config/env';
import { ForbiddenError } from './domain/errors/AppError';
import type { Logger } from './infrastructure/observability/logger';
import { createHttpLogger } from './infrastructure/observability/httpLogger';
import type { RedisClient } from './infrastructure/redis/redisClient';
import { correlationIdMiddleware } from './presentation/http/middlewares/correlationId';
import { createErrorHandler, notFoundHandler } from './presentation/http/middlewares/errorHandler';
import { rateLimit } from './presentation/http/middlewares/rateLimit';
import {
  createAdminRouter,
  type AdminRouteDependencies,
} from './presentation/http/routes/adminRoutes';
import {
  createAuthRouter,
  type AuthRouteDependencies,
} from './presentation/http/routes/authRoutes';
import {
  createCircleRouter,
  type CircleRouteDependencies,
} from './presentation/http/routes/circleRoutes';
import {
  createCircleStreamRouter,
  type CircleStreamRouteDependencies,
} from './presentation/http/routes/circleStreamRoutes';
import { createHealthRouter } from './presentation/http/routes/healthRoutes';
import {
  createPaymentRouter,
  type PaymentRouteDependencies,
} from './presentation/http/routes/paymentRoutes';

export interface AppDependencies {
  logger: Logger;
  isDatabaseConnected: () => boolean;
  env?: Env;
  redis?: RedisClient;
  authDependencies?: AuthRouteDependencies;
  circleDependencies?: CircleRouteDependencies;
  paymentDependencies?: PaymentRouteDependencies;
  streamDependencies?: CircleStreamRouteDependencies;
  adminDependencies?: AdminRouteDependencies;
}

export function createApp({
  logger,
  isDatabaseConnected,
  env,
  redis,
  authDependencies,
  circleDependencies,
  paymentDependencies,
  streamDependencies,
  adminDependencies,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  if (env) {
    app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY));
  }

  app.use(correlationIdMiddleware());
  app.use(createHttpLogger(logger));
  app.use(helmet());

  const allowedOrigins = parseCorsOrigins(env?.CORS_ORIGIN);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (origin === undefined || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new ForbiddenError('Origin is not allowed by CORS'));
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  if (redis) {
    app.use(rateLimit({ redis, logger }));
  }

  app.use(createHealthRouter({ isDatabaseConnected }));
  if (authDependencies) {
    app.use('/api/v1/auth', createAuthRouter(authDependencies));
  }
  if (circleDependencies) {
    app.use('/api/v1/circles', createCircleRouter(circleDependencies));
  }
  if (paymentDependencies) {
    app.use('/api/v1/circles', createPaymentRouter(paymentDependencies));
  }
  if (streamDependencies) {
    app.use('/api/v1/circles', createCircleStreamRouter(streamDependencies));
  }
  if (adminDependencies) {
    app.use('/api/v1/admin', createAdminRouter(adminDependencies));
  }
  app.use(notFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
}
