import { loadEnv, type Env } from './config/env';
import { MongoConnection } from './infrastructure/db/mongoConnection';
import { syncAllIndexes } from './infrastructure/db/models';
import { createLogger, serializeError } from './infrastructure/observability/logger';

async function main(): Promise<void> {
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
    await syncAllIndexes();
    logger.info('MongoDB indexes synchronized');
  } catch (error) {
    logger.error('Failed to synchronize MongoDB indexes', { error: serializeError(error) });
    process.exitCode = 1;
  } finally {
    await mongoConnection.disconnect().catch((error: unknown) => {
      logger.error('Failed to disconnect from MongoDB', { error: serializeError(error) });
      process.exitCode = 1;
    });
  }
}

void main();
