import { Router } from 'express';
import { z } from 'zod';

import { ActivateCircleUseCase } from '../../../application/use-cases/circles/ActivateCircleUseCase';
import { CreateCircleUseCase } from '../../../application/use-cases/circles/CreateCircleUseCase';
import { GetCircleUseCase } from '../../../application/use-cases/circles/GetCircleUseCase';
import { GetCurrentTurnUseCase } from '../../../application/use-cases/circles/GetCurrentTurnUseCase';
import { UpdateCircleUseCase } from '../../../application/use-cases/circles/UpdateCircleUseCase';
import { AddMemberUseCase } from '../../../application/use-cases/memberships/AddMemberUseCase';
import { ListPaymentsUseCase } from '../../../application/use-cases/payments/ListPaymentsUseCase';
import { ListPayoutsUseCase } from '../../../application/use-cases/payouts/ListPayoutsUseCase';
import { AssignTurnsUseCase } from '../../../application/use-cases/turns/AssignTurnsUseCase';
import { BadRequestError } from '../../../domain/errors/AppError';
import { authGuard } from '../middlewares/auth';
import { idSchema, validateBody } from '../middlewares/validation';
import type { RouteDependencies } from './routeDependencies';

const reminderSettingsSchema = z
  .object({
    enabled: z.boolean(),
    daysBeforeDue: z.number().int().min(0).max(30),
  })
  .strict();

const createSchema = z
  .object({
    name: z.string(),
    contributionAmount: z.number(),
    frequency: z.enum(['weekly', 'monthly']),
    startDate: z.coerce.date(),
    reminderSettings: reminderSettingsSchema.optional(),
  })
  .strict();
const updateSchema = z
  .object({
    name: z.string().optional(),
    contributionAmount: z.number().optional(),
    frequency: z.enum(['weekly', 'monthly']).optional(),
    startDate: z.coerce.date().optional(),
    reminderSettings: reminderSettingsSchema.optional(),
  })
  .strict();
const memberSchema = z.object({ userId: idSchema }).strict();
const turnsSchema = z.object({ membershipIds: z.array(idSchema) }).strict();

export type CircleRouteDependencies = RouteDependencies;

function parseCycleNumberQuery(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    throw new BadRequestError('cycleNumber query must be a positive integer');
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestError('cycleNumber query must be a positive integer');
  }
  return parsed;
}

export function createCircleRouter(deps: CircleRouteDependencies): Router {
  const router = Router();
  router.use(authGuard(deps.tokens));

  router.post('/', validateBody(createSchema), async (request, response, next) => {
    try {
      const result = await new CreateCircleUseCase(deps).execute({
        name: request.body.name as string,
        contributionAmount: request.body.contributionAmount as number,
        frequency: request.body.frequency as 'weekly' | 'monthly',
        startDate: request.body.startDate as Date,
        ...(request.body.reminderSettings !== undefined
          ? {
              reminderSettings: request.body.reminderSettings as {
                enabled: boolean;
                daysBeforeDue: number;
              },
            }
          : {}),
        actorId: request.auth!.sub,
      });
      response.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:circleId', async (request, response, next) => {
    try {
      response.json(
        await new GetCircleUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:circleId/current-turn', async (request, response, next) => {
    try {
      response.json(
        await new GetCurrentTurnUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:circleId/payments', async (request, response, next) => {
    try {
      response.json(
        await new ListPaymentsUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
          cycleNumber: parseCycleNumberQuery(request.query.cycleNumber),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:circleId/payouts', async (request, response, next) => {
    try {
      response.json(
        await new ListPayoutsUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:circleId', validateBody(updateSchema), async (request, response, next) => {
    try {
      const body = request.body as {
        name?: string;
        contributionAmount?: number;
        frequency?: 'weekly' | 'monthly';
        startDate?: Date;
        reminderSettings?: { enabled: boolean; daysBeforeDue: number };
      };
      const result = await new UpdateCircleUseCase(deps).execute({
        actorId: request.auth!.sub,
        circleId: String(request.params.circleId),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.contributionAmount !== undefined
          ? { contributionAmount: body.contributionAmount }
          : {}),
        ...(body.frequency !== undefined ? { frequency: body.frequency } : {}),
        ...(body.startDate !== undefined ? { startDate: body.startDate } : {}),
        ...(body.reminderSettings !== undefined ? { reminderSettings: body.reminderSettings } : {}),
      });
      response.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/:circleId/members', validateBody(memberSchema), async (request, response, next) => {
    try {
      response.status(201).json(
        await new AddMemberUseCase(deps).execute({
          userId: request.body.userId as string,
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.put('/:circleId/turns', validateBody(turnsSchema), async (request, response, next) => {
    try {
      response.json(
        await new AssignTurnsUseCase(deps).execute({
          membershipIds: request.body.membershipIds as string[],
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post('/:circleId/activate', async (request, response, next) => {
    try {
      response.json(
        await new ActivateCircleUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
