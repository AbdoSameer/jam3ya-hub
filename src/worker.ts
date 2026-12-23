import { loadEnv, type Env } from './config/env';
import { serializeError } from './infrastructure/observability/logger';
import { createWorkerContainer } from './workerContainer';

async function main(): Promise<void> {
  let env: Env;
  try {
    env = loadEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const container = createWorkerContainer(env);
  const { logger, mongoConnection } = container;

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: serializeError(reason) });
    process.exit(1);
  });

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { error: serializeError(error) });
    process.exit(1);
  });

  try {
    await mongoConnection.connect();
  } catch (error) {
    logger.error('Failed to connect to MongoDB', { error: serializeError(error) });
    process.exit(1);
  }

  container.start();
  logger.info('Worker started');

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info('Worker shutdown started', { signal });
    try {
      await container.close();
      logger.info('Worker shutdown complete');
      process.exit(0);
    } catch (error) {
      logger.error('Worker shutdown failed', { error: serializeError(error) });
      process.exit(1);
    }
  };

  const handleSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void shutdown(signal);
  };

  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGINT', () => handleSignal('SIGINT'));
}

main().catch((error: unknown) => {
  console.error(
    'Fatal worker startup error:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});
