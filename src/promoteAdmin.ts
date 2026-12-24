import { PromoteAdminUseCase } from './application/use-cases/admin/PromoteAdminUseCase';
import { loadEnv, type Env } from './config/env';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { MongoUserRepository } from './infrastructure/db/repositories/MongoUserRepository';
import { createLogger, serializeError } from './infrastructure/observability/logger';

function targetEmail(): string {
  return (process.argv[2] ?? process.env.ADMIN_EMAIL ?? '').trim();
}

async function main(): Promise<void> {
  const email = targetEmail();
  if (email.length === 0) {
    console.error('Usage: npm run admin:promote -- <email> (or set ADMIN_EMAIL)');
    process.exitCode = 1;
    return;
  }

  let env: Env;
  try {
    env = loadEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const logger = createLogger({
    level: env.NODE_ENV === 'development' ? 'debug' : 'info',
  });
  const mongoConnection = new MongoConnection({
    uri: env.MONGODB_URI,
    logger,
    autoIndex: false,
  });

  try {
    await mongoConnection.connect();
    const result = await new PromoteAdminUseCase({
      users: new MongoUserRepository(),
      clock: { now: () => new Date() },
    }).execute({ email });
    logger.info('Platform admin promotion complete', {
      userId: result.user.id,
      email: result.user.email,
      platformRole: result.user.platformRole,
      changed: result.changed,
      database: mongoConnection.databaseName,
    });
  } catch (error) {
    logger.error('Failed to promote platform admin', {
      email,
      database: mongoConnection.databaseName,
      error: serializeError(error),
    });
    process.exitCode = 1;
  } finally {
    await mongoConnection.disconnect().catch((error: unknown) => {
      logger.error('Failed to disconnect from MongoDB', { error: serializeError(error) });
      process.exitCode = 1;
    });
  }
}

void main();
