import express, { type Express } from 'express';

import { createHttpLogger } from './infrastructure/observability/httpLogger';
import type { Logger } from './infrastructure/observability/logger';
import { correlationIdMiddleware } from './presentation/http/middlewares/correlationId';
import { createErrorHandler, notFoundHandler } from './presentation/http/middlewares/errorHandler';
import { createHealthRouter } from './presentation/http/routes/healthRoutes';

export interface AppDependencies {
  logger: Logger;
  isDatabaseConnected: () => boolean;
}

export function createApp({ logger, isDatabaseConnected }: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(correlationIdMiddleware());
  app.use(createHttpLogger(logger));
  app.use(createHealthRouter({ isDatabaseConnected }));
  app.use(notFoundHandler());
  app.use(createErrorHandler(logger));

  return app;
}
