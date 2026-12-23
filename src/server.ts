import type { Server } from 'node:http';

import { loadEnv, type Env } from './config/env';
import { createApiContainer, type ApiContainer } from './container';
import { serializeError } from './infrastructure/observability/logger';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function closeHttpServer(server: Server, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.closeAllConnections();
    }, timeoutMs);
    timer.unref();

    server.close((error) => {
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
    server.closeIdleConnections();
  });
}

async function shutdown(
  signal: NodeJS.Signals,
  server: Server,
  container: ApiContainer,
): Promise<void> {
  const { logger, mongoConnection } = container;
  logger.info('Shutdown started', { signal });

  try {
    await closeHttpServer(server, SHUTDOWN_TIMEOUT_MS);
    await container.close();
    await mongoConnection.disconnect();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error('Shutdown failed', { error: serializeError(error) });
    process.exit(1);
  }
}

async function main(): Promise<void> {
  let env: Env;
  try {
    env = loadEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const container = createApiContainer(env);
  const { logger, mongoConnection, app } = container;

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

  const server = app.listen(env.PORT, () => {
    logger.info('API server listening', { port: env.PORT });
  });

  server.on('error', (error) => {
    logger.error('HTTP server error', { error: serializeError(error) });
    process.exit(1);
  });

  let shuttingDown = false;
  const handleSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void shutdown(signal, server, container);
  };

  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGINT', () => handleSignal('SIGINT'));
}

main().catch((error: unknown) => {
  console.error('Fatal startup error:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
