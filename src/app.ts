import express, { type Express } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

import { createHttpLogger } from './infrastructure/observability/httpLogger';
import type { Logger } from './infrastructure/observability/logger';
import { correlationIdMiddleware } from './presentation/http/middlewares/correlationId';
import { createErrorHandler, notFoundHandler } from './presentation/http/middlewares/errorHandler';
import { createHealthRouter } from './presentation/http/routes/healthRoutes';
import { createAuthRouter } from './presentation/http/routes/authRoutes';
import type { Env } from './config/env';
import {
  createCircleRouter,
  type CircleRouteDependencies,
} from './presentation/http/routes/circleRoutes';
import {
  createPaymentRouter,
  type PaymentRouteDependencies,
} from './presentation/http/routes/paymentRoutes';
import type { RedisClient } from './infrastructure/redis/redisClient';

export interface AppDependencies {
  logger: Logger;
  isDatabaseConnected: () => boolean;
  env?: Env;
  circleDependencies?: CircleRouteDependencies;
  paymentDependencies?: PaymentRouteDependencies;
  redis?: RedisClient;
}

export function createApp({
  logger,
  isDatabaseConnected,
  env,
  circleDependencies,
  paymentDependencies,
  redis,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env?.CORS_ORIGIN ?? 'http://localhost:3000', credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(correlationIdMiddleware());
  app.use(createHttpLogger(logger));
  app.use(createHealthRouter({ isDatabaseConnected }));
  if (env) {
    app.use('/api/v1/auth', createAuthRouter(env.JWT_ACCESS_SECRET, redis, logger));
    if (circleDependencies)
      app.use('/api/v1/circles', createCircleRouter(circleDependencies, env.JWT_ACCESS_SECRET));
    if (paymentDependencies)
      app.use(
        '/api/v1/circles',
        createPaymentRouter(paymentDependencies, env.JWT_ACCESS_SECRET, redis),
      );
  }
  app.use(notFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
}
