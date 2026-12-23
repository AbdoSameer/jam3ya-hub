import type { Express } from 'express';

import { createApp } from './app';
import { RefreshSessionUseCase } from './application/use-cases/auth/RefreshSessionUseCase';
import { LoginUseCase } from './application/use-cases/auth/LoginUseCase';
import { LogoutUseCase } from './application/use-cases/auth/LogoutUseCase';
import { RegisterUseCase } from './application/use-cases/auth/RegisterUseCase';
import { AuthorizeCircleStreamUseCase } from './application/use-cases/circles/AuthorizeCircleStreamUseCase';
import type { Env } from './config/env';
import { Hs256TokenService } from './infrastructure/auth/jwt';
import { ScryptPasswordHasher } from './infrastructure/auth/password';
import { CryptoRefreshTokenGenerator } from './infrastructure/auth/refreshTokenGenerator';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { MongoUnitOfWork } from './infrastructure/db/mongoUnitOfWork';
import { ObjectIdGenerator } from './infrastructure/db/ObjectIdGenerator';
import { MongoCircleRepository } from './infrastructure/db/repositories/MongoCircleRepository';
import { MongoIdempotencyRepository } from './infrastructure/db/repositories/MongoIdempotencyRepository';
import { MongoMembershipRepository } from './infrastructure/db/repositories/MongoMembershipRepository';
import { MongoOutboxRepository } from './infrastructure/db/repositories/MongoOutboxRepository';
import { MongoPaymentRepository } from './infrastructure/db/repositories/MongoPaymentRepository';
import { MongoPayoutRepository } from './infrastructure/db/repositories/MongoPayoutRepository';
import { MongoRefreshTokenRepository } from './infrastructure/db/repositories/MongoRefreshTokenRepository';
import { MongoTurnRepository } from './infrastructure/db/repositories/MongoTurnRepository';
import { MongoUserRepository } from './infrastructure/db/repositories/MongoUserRepository';
import { RedisEventBus } from './infrastructure/events/redisEventBus';
import { createLogger, type Logger } from './infrastructure/observability/logger';
import { DeadLetterService } from './infrastructure/queue/deadLetter';
import { QUEUE_NAMES } from './infrastructure/queue/jobNames';
import { closeQueues, createQueues, type QueueSet } from './infrastructure/queue/queues';
import { queueConnection } from './infrastructure/redis/connectionOptions';
import { RedisIdempotencyLock } from './infrastructure/redis/idempotencyLock';
import {
  closeRedisClient,
  createRedisClient,
  createRedisSubscriber,
  type RedisClient,
} from './infrastructure/redis/redisClient';
import { SseGateway } from './presentation/http/realtime/sseGateway';
import type { AdminRouteDependencies } from './presentation/http/routes/adminRoutes';
import type { AuthRouteDependencies } from './presentation/http/routes/authRoutes';
import type { CircleStreamRouteDependencies } from './presentation/http/routes/circleStreamRoutes';
import type { RouteDependencies } from './presentation/http/routes/routeDependencies';

export interface ApiContainer {
  env: Env;
  logger: Logger;
  mongoConnection: MongoConnection;
  app: Express;
  close: () => Promise<void>;
}

/**
 * Composition root for the HTTP API. Access tokens are verified in the API;
 * refresh tokens live in httpOnly cookies; Redis backs rate limiting,
 * idempotency locks, the SSE Pub/Sub subscriber and admin DLQ replay.
 */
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
  const clock = { now: () => new Date() };
  const ids = new ObjectIdGenerator();

  const users = new MongoUserRepository();
  const refreshTokens = new MongoRefreshTokenRepository();
  const circles = new MongoCircleRepository();
  const memberships = new MongoMembershipRepository();
  const turns = new MongoTurnRepository(unitOfWork);
  const payments = new MongoPaymentRepository();
  const payouts = new MongoPayoutRepository();
  const outbox = new MongoOutboxRepository();
  const idempotency = new MongoIdempotencyRepository();

  const tokens = new Hs256TokenService(env.JWT_ACCESS_SECRET);
  const passwordHasher = new ScryptPasswordHasher();
  const refreshTokenGenerator = new CryptoRefreshTokenGenerator();

  const redis: RedisClient = createRedisClient(env.REDIS_URL, logger);
  const subscriber: RedisClient = createRedisSubscriber(env.REDIS_URL, logger);
  const eventBus = new RedisEventBus(subscriber, logger);
  const idempotencyLock = new RedisIdempotencyLock(redis, logger);

  const queues: QueueSet = createQueues({
    connection: queueConnection(env.REDIS_URL),
    logger,
  });
  const deadLetters = new DeadLetterService({
    dlqQueue: queues.deadLetters,
    sourceQueues: {
      [QUEUE_NAMES.events]: queues.events,
      [QUEUE_NAMES.reminders]: queues.reminders,
    },
    clock,
    logger,
  });

  const routeDependencies: RouteDependencies = {
    tokens,
    users,
    circles,
    memberships,
    turns,
    payments,
    payouts,
    outbox,
    idempotency,
    idempotencyLock,
    unitOfWork,
    clock,
    ids,
  };

  const authDependencies: AuthRouteDependencies = {
    register: new RegisterUseCase({ users, passwordHasher, clock, ids }),
    login: new LoginUseCase({
      users,
      refreshTokens,
      passwordHasher,
      refreshTokenGenerator,
      tokens,
      clock,
    }),
    refreshSession: new RefreshSessionUseCase({
      users,
      refreshTokens,
      refreshTokenGenerator,
      tokens,
      clock,
      unitOfWork,
    }),
    logout: new LogoutUseCase({ refreshTokens, refreshTokenGenerator, clock }),
    cookieSecure: env.NODE_ENV === 'production',
  };

  const streamDependencies: CircleStreamRouteDependencies = {
    tokens,
    gateway: new SseGateway({
      eventBus,
      authorize: new AuthorizeCircleStreamUseCase({ circles, memberships }),
      memberships,
      logger,
    }),
  };

  const adminDependencies: AdminRouteDependencies = { tokens, deadLetters };

  const app = createApp({
    logger,
    isDatabaseConnected: () => mongoConnection.isConnected(),
    env,
    redis,
    authDependencies,
    circleDependencies: routeDependencies,
    paymentDependencies: routeDependencies,
    streamDependencies,
    adminDependencies,
  });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await closeQueues(queues);
    await Promise.all([closeRedisClient(subscriber), closeRedisClient(redis)]);
  };

  return { env, logger, mongoConnection, app, close };
}
