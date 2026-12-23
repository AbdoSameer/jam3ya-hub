import { Router } from 'express';

import { ListDeadLettersUseCase } from '../../../application/use-cases/admin/ListDeadLettersUseCase';
import { ReplayDeadLetterUseCase } from '../../../application/use-cases/admin/ReplayDeadLetterUseCase';
import { BadRequestError } from '../../../domain/errors/AppError';
import { authGuard } from '../middlewares/auth';
import type { AdminRouteDependencies } from './routeDependencies';
export type { AdminRouteDependencies };

function parseDlqJobId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 300) {
    throw new BadRequestError('A valid dead letter job id is required');
  }
  return value;
}

export function createAdminRouter(deps: AdminRouteDependencies): Router {
  const router = Router();
  router.use(authGuard(deps.tokens));

  router.get('/dead-letters', async (request, response, next) => {
    try {
      response.json(
        await new ListDeadLettersUseCase({ deadLetters: deps.deadLetters }).execute({
          actorId: request.auth!.sub,
          actorRole: request.auth!.role,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post('/dead-letters/:dlqJobId/replay', async (request, response, next) => {
    try {
      response.json(
        await new ReplayDeadLetterUseCase({ deadLetters: deps.deadLetters }).execute({
          actorId: request.auth!.sub,
          actorRole: request.auth!.role,
          dlqJobId: parseDlqJobId(request.params.dlqJobId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
