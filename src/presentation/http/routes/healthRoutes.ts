import { Router } from 'express';

import { ServiceUnavailableError } from '../../../domain/errors/AppError';

export interface HealthRouteDependencies {
  isDatabaseConnected: () => boolean;
}

export function createHealthRouter({ isDatabaseConnected }: HealthRouteDependencies): Router {
  const router = Router();

  router.get('/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });

  router.get('/ready', (_request, response, next) => {
    if (!isDatabaseConnected()) {
      next(new ServiceUnavailableError('Service is not ready'));
      return;
    }

    response.status(200).json({ status: 'ready', checks: { database: 'up' } });
  });

  return router;
}
