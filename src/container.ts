import type { Express } from 'express';

import { createApp } from './app';
import type { Env } from './config/env';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { createLogger, type Logger } from './infrastructure/observability/logger';
import { MongoCircleRepository } from './infrastructure/db/repositories/MongoCircleRepository';
import { MongoMembershipRepository } from './infrastructure/db/repositories/MongoMembershipRepository';
import { MongoTurnRepository } from './infrastructure/db/repositories/MongoTurnRepository';
import { MongoUserRepository } from './infrastructure/db/repositories/MongoUserRepository';
import { MongoUnitOfWork } from './infrastructure/db/mongoUnitOfWork';
import { ObjectIdGenerator } from './infrastructure/db/ObjectIdGenerator';
import { MongoPaymentRepository } from './infrastructure/db/repositories/MongoPaymentRepository';
import { MongoPayoutRepository } from './infrastructure/db/repositories/MongoPayoutRepository';
import { createRedisClient } from './infrastructure/redis/redisClient';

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
  const unitOfWork = new MongoUnitOfWork();
  const circleDependencies = {
    circles: new MongoCircleRepository(),
    memberships: new MongoMembershipRepository(),
    turns: new MongoTurnRepository(unitOfWork),
    users: new MongoUserRepository(),
    clock: { now: () => new Date() },
    ids: new ObjectIdGenerator(),
  };
  const paymentDependencies = {
    ...circleDependencies,
    payments: new MongoPaymentRepository(),
    payouts: new MongoPayoutRepository(),
  };
  const redis = createRedisClient(env.REDIS_URL);

  const app = createApp({
    logger,
    isDatabaseConnected: () => mongoConnection.isConnected(),
    env,
    circleDependencies,
    paymentDependencies,
    redis,
  });

  return { env, logger, mongoConnection, app };
}
