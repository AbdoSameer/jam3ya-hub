import type { Express } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { createApp } from '../../src/app';
import { RefreshSessionUseCase } from '../../src/application/use-cases/auth/RefreshSessionUseCase';
import { LoginUseCase } from '../../src/application/use-cases/auth/LoginUseCase';
import { LogoutUseCase } from '../../src/application/use-cases/auth/LogoutUseCase';
import { RegisterUseCase } from '../../src/application/use-cases/auth/RegisterUseCase';
import { AuthorizeCircleStreamUseCase } from '../../src/application/use-cases/circles/AuthorizeCircleStreamUseCase';
import { loadEnv, type Env } from '../../src/config/env';
import { Hs256TokenService } from '../../src/infrastructure/auth/jwt';
import { ScryptPasswordHasher } from '../../src/infrastructure/auth/password';
import { CryptoRefreshTokenGenerator } from '../../src/infrastructure/auth/refreshTokenGenerator';
import { UserModel } from '../../src/infrastructure/db/models';
import { MongoUnitOfWork } from '../../src/infrastructure/db/mongoUnitOfWork';
import { ObjectIdGenerator } from '../../src/infrastructure/db/ObjectIdGenerator';
import { MongoCircleRepository } from '../../src/infrastructure/db/repositories/MongoCircleRepository';
import { MongoIdempotencyRepository } from '../../src/infrastructure/db/repositories/MongoIdempotencyRepository';
import { MongoMembershipRepository } from '../../src/infrastructure/db/repositories/MongoMembershipRepository';
import { MongoOutboxRepository } from '../../src/infrastructure/db/repositories/MongoOutboxRepository';
import { MongoPaymentRepository } from '../../src/infrastructure/db/repositories/MongoPaymentRepository';
import { MongoPayoutRepository } from '../../src/infrastructure/db/repositories/MongoPayoutRepository';
import { MongoRefreshTokenRepository } from '../../src/infrastructure/db/repositories/MongoRefreshTokenRepository';
import { MongoTurnRepository } from '../../src/infrastructure/db/repositories/MongoTurnRepository';
import { MongoUserRepository } from '../../src/infrastructure/db/repositories/MongoUserRepository';
import { createLogger, type Logger } from '../../src/infrastructure/observability/logger';
import type { DeadLetterHandler } from '../../src/application/ports/DeadLetterHandler';
import type { IdempotencyLock } from '../../src/application/ports/IdempotencyLock';
import type { RedisClient } from '../../src/infrastructure/redis/redisClient';
import { SseGateway } from '../../src/presentation/http/realtime/sseGateway';
import type { AdminRouteDependencies } from '../../src/presentation/http/routes/adminRoutes';
import type { AuthRouteDependencies } from '../../src/presentation/http/routes/authRoutes';
import type { CircleStreamRouteDependencies } from '../../src/presentation/http/routes/circleStreamRoutes';
import type { RouteDependencies } from '../../src/presentation/http/routes/routeDependencies';
import { InMemoryIdempotencyLock } from './inMemoryRepositories';

export const TEST_JWT_SECRET = 'test-only-jwt-secret-with-more-than-32-chars';
export const TEST_PASSWORD = 'correct-horse-battery';
export const TEST_MONGODB_URI = 'mongodb://127.0.0.1:27017/jam3ya_test';

export interface SignUpResult {
  userId: string;
  email: string;
  accessToken: string;
  refreshCookie: string;
}

export interface SignUpOptions {
  email: string;
  password?: string;
  platformRole?: 'user' | 'admin';
}

export interface HttpTestApi {
  app: Express;
  deps: RouteDependencies;
  logger: Logger;
  tokens: Hs256TokenService;
  idempotencyLock: IdempotencyLock;
  env: Env;
  gateway?: SseGateway;
  signUp(options: SignUpOptions): Promise<SignUpResult>;
  login(email: string, password?: string): Promise<SignUpResult>;
}

export interface HttpTestApiOptions {
  redis?: RedisClient;
  idempotencyLock?: IdempotencyLock;
  deadLetters?: DeadLetterHandler;
  logger?: Logger;
  env?: Env;
  tokenTtlSeconds?: number;
  stream?: {
    eventBus: ConstructorParameters<typeof SseGateway>[0]['eventBus'];
    heartbeatMs?: number;
    membershipCheckMs?: number;
    maxConnectionsPerUser?: number;
  };
}

class EmptyDeadLetterHandler implements DeadLetterHandler {
  async list() {
    return [];
  }

  async replay() {
    return { replayed: false, alreadyReplayed: false, dlqJobId: 'none', replayJobId: null };
  }
}

export function refreshCookieFrom(response: request.Response): string {
  const header = response.headers['set-cookie'];
  const cookies = Array.isArray(header) ? header : header === undefined ? [] : [header];
  const cookie = cookies.find((value) => value.startsWith('refresh_token='));
  if (!cookie) {
    throw new Error('Expected a refresh_token Set-Cookie header');
  }
  return cookie.split(';')[0] as string;
}

/**
 * Builds the real HTTP composition against the connected test MongoDB with an
 * in-memory idempotency lock by default. Rate limiting is enabled only when a
 * Redis client is supplied.
 */
export function createHttpTestApi(options: HttpTestApiOptions = {}): HttpTestApi {
  const env =
    options.env ??
    loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: TEST_MONGODB_URI,
      REDIS_URL: 'redis://127.0.0.1:6379',
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      CORS_ORIGIN: 'http://allowed.test',
    });
  const logger = options.logger ?? createLogger({ silent: true });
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
  const idempotencyLock = options.idempotencyLock ?? new InMemoryIdempotencyLock();

  const tokens = new Hs256TokenService(env.JWT_ACCESS_SECRET, {
    ...(options.tokenTtlSeconds !== undefined ? { ttlSeconds: options.tokenTtlSeconds } : {}),
  });
  const passwordHasher = new ScryptPasswordHasher();
  const refreshTokenGenerator = new CryptoRefreshTokenGenerator();

  const deps: RouteDependencies = {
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

  let gateway: SseGateway | undefined;
  let streamDependencies: CircleStreamRouteDependencies | undefined;
  if (options.stream) {
    gateway = new SseGateway({
      eventBus: options.stream.eventBus,
      authorize: new AuthorizeCircleStreamUseCase({ circles, memberships }),
      memberships,
      logger,
      ...(options.stream.heartbeatMs !== undefined
        ? { heartbeatMs: options.stream.heartbeatMs }
        : {}),
      ...(options.stream.membershipCheckMs !== undefined
        ? { membershipCheckMs: options.stream.membershipCheckMs }
        : {}),
      ...(options.stream.maxConnectionsPerUser !== undefined
        ? { maxConnectionsPerUser: options.stream.maxConnectionsPerUser }
        : {}),
    });
    streamDependencies = { tokens, gateway };
  }

  const adminDependencies: AdminRouteDependencies = {
    tokens,
    deadLetters: options.deadLetters ?? new EmptyDeadLetterHandler(),
  };

  const app = createApp({
    logger,
    isDatabaseConnected: () => mongoose.connection.readyState === 1,
    env,
    ...(options.redis !== undefined ? { redis: options.redis } : {}),
    authDependencies,
    circleDependencies: deps,
    paymentDependencies: deps,
    ...(streamDependencies !== undefined ? { streamDependencies } : {}),
    adminDependencies,
  });

  const login = async (email: string, password = TEST_PASSWORD): Promise<SignUpResult> => {
    const response = await request(app).post('/api/v1/auth/login').send({ email, password });
    if (response.status !== 200) {
      throw new Error(`Login failed with status ${response.status}`);
    }
    return {
      userId: decodeTokenSubject(tokens, response.body.accessToken as string),
      email,
      accessToken: response.body.accessToken as string,
      refreshCookie: refreshCookieFrom(response),
    };
  };

  const signUp = async ({
    email,
    password = TEST_PASSWORD,
    platformRole,
  }: SignUpOptions): Promise<SignUpResult> => {
    const registered = await request(app).post('/api/v1/auth/register').send({ email, password });
    if (registered.status !== 201) {
      throw new Error(`Register failed with status ${registered.status}`);
    }
    if (platformRole === 'admin') {
      // There is no public API to set platformRole; tests promote directly.
      await UserModel.updateOne(
        { _id: registered.body.user.id },
        { $set: { platformRole: 'admin' } },
      ).exec();
    }
    const session = await login(email, password);
    return { ...session, userId: registered.body.user.id as string };
  };

  return {
    app,
    deps,
    logger,
    tokens,
    idempotencyLock,
    env,
    ...(gateway !== undefined ? { gateway } : {}),
    signUp,
    login,
  };
}

function decodeTokenSubject(tokens: Hs256TokenService, accessToken: string): string {
  return tokens.verifyAccessToken(accessToken).sub;
}
