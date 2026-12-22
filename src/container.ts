import type { Express } from 'express';

import { createApp } from './app';
import type { Env } from './config/env';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { createLogger, type Logger } from './infrastructure/observability/logger';

export interface ApiContainer {
  env: Env;
  logger: Logger;
  mongoConnection: MongoConnection;
  app: Express;
}

export function createApiContainer(env: Env): ApiContainer {
  const logger = createLogger({
    level: env.NODE_ENV === 'development' ? 'debug' : 'info',
  });

  const mongoConnection = new MongoConnection({
    uri: env.MONGODB_URI,
    logger,
    autoIndex: env.NODE_ENV !== 'production',
  });

  const app = createApp({
    logger,
    isDatabaseConnected: () => mongoConnection.isConnected(),
  });

  return { env, logger, mongoConnection, app };
}
