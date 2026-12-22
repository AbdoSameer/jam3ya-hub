import { Router } from 'express';
import { z } from 'zod';
import { CreateCircleUseCase } from '../../../application/use-cases/circles/CreateCircleUseCase';
import { UpdateCircleUseCase } from '../../../application/use-cases/circles/UpdateCircleUseCase';
import { ActivateCircleUseCase } from '../../../application/use-cases/circles/ActivateCircleUseCase';
import { GetCurrentTurnUseCase } from '../../../application/use-cases/circles/GetCurrentTurnUseCase';
import { AddMemberUseCase } from '../../../application/use-cases/memberships/AddMemberUseCase';
import { AssignTurnsUseCase } from '../../../application/use-cases/turns/AssignTurnsUseCase';
import { authGuard } from '../middlewares/auth';
import { validateBody, idSchema } from '../middlewares/validation';
import type { CircleRepository } from '../../../application/ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../../application/ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../../application/ports/repositories/TurnRepository';
import type { UserRepository } from '../../../application/ports/repositories/UserRepository';
import type { Clock } from '../../../application/ports/Clock';
import type { IdGenerator } from '../../../application/ports/IdGenerator';

const createSchema = z
  .object({
    name: z.string(),
    contributionAmount: z.number(),
    frequency: z.enum(['weekly', 'monthly']),
    startDate: z.coerce.date(),
    reminderSettings: z
      .object({ enabled: z.boolean(), daysBeforeDue: z.number().int().min(0).max(30) })
      .optional(),
  })
  .strict();
const memberSchema = z.object({ userId: idSchema }).strict();
const turnsSchema = z.object({ membershipIds: z.array(idSchema) }).strict();

export interface CircleRouteDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  users: UserRepository;
  clock: Clock;
  ids: IdGenerator;
}

export function createCircleRouter(deps: CircleRouteDependencies, secret: string): Router {
  const router = Router();
  router.use(authGuard(secret));
  router.post('/', validateBody(createSchema), async (req, res, next) => {
    try {
      res
        .status(201)
        .json(await new CreateCircleUseCase(deps).execute({ ...req.body, actorId: req.auth!.sub }));
    } catch (e) {
      next(e);
    }
  });
  router.get('/:circleId/current-turn', async (req, res, next) => {
    try {
      res.json(
        await new GetCurrentTurnUseCase(deps).execute({
          actorId: req.auth!.sub,
          circleId: req.params.circleId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.patch('/:circleId', validateBody(createSchema.partial()), async (req, res, next) => {
    try {
      res.json(
        await new UpdateCircleUseCase(deps).execute({
          ...req.body,
          actorId: req.auth!.sub,
          circleId: req.params.circleId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.post('/:circleId/members', validateBody(memberSchema), async (req, res, next) => {
    try {
      res.status(201).json(
        await new AddMemberUseCase(deps).execute({
          ...req.body,
          actorId: req.auth!.sub,
          circleId: req.params.circleId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.put('/:circleId/turns', validateBody(turnsSchema), async (req, res, next) => {
    try {
      res.json(
        await new AssignTurnsUseCase(deps).execute({
          ...req.body,
          actorId: req.auth!.sub,
          circleId: req.params.circleId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.post('/:circleId/activate', async (req, res, next) => {
    try {
      res.json(
        await new ActivateCircleUseCase(deps).execute({
          actorId: req.auth!.sub,
          circleId: req.params.circleId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  return router;
}
