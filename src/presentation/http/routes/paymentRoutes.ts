import { Router } from 'express';
import { z } from 'zod';
import { RecordPaymentUseCase } from '../../../application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../application/use-cases/payments/VoidPaymentUseCase';
import { RecordPayoutUseCase } from '../../../application/use-cases/payouts/RecordPayoutUseCase';
import { authGuard } from '../middlewares/auth';
import { validateBody, idSchema } from '../middlewares/validation';
import { BadRequestError } from '../../../domain/errors/AppError';
import type { RedisClient } from '../../../infrastructure/redis/redisClient';
import { idempotency } from '../middlewares/idempotency';
import type { CircleRepository } from '../../../application/ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../../application/ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../../application/ports/repositories/TurnRepository';
import type { PaymentRepository } from '../../../application/ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../../application/ports/repositories/PayoutRepository';
import type { Clock } from '../../../application/ports/Clock';
import type { IdGenerator } from '../../../application/ports/IdGenerator';

const paymentSchema = z
  .object({
    payerTurnId: idSchema,
    cycleNumber: z.number().int().positive(),
    amount: z.number().int().positive(),
  })
  .strict();

export interface PaymentRouteDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  payouts: PayoutRepository;
  clock: Clock;
  ids: IdGenerator;
}

export function createPaymentRouter(
  deps: PaymentRouteDependencies,
  secret: string,
  redis?: RedisClient,
): Router {
  const router = Router();
  router.use(authGuard(secret));
  if (redis) router.use(idempotency(redis));
  router.use((req, _res, next) => {
    if (req.method !== 'GET' && !req.header('Idempotency-Key')) {
      next(new BadRequestError('Idempotency-Key header is required'));
      return;
    }
    next();
  });
  router.post('/:circleId/payments', validateBody(paymentSchema), async (req, res, next) => {
    try {
      res.status(201).json(
        await new RecordPaymentUseCase(deps).execute({
          ...req.body,
          actorId: req.auth!.sub,
          circleId: String(req.params.circleId),
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.post(
    '/:circleId/payments/:paymentId/void',
    validateBody(z.object({ reason: z.string().min(1).max(500) }).strict()),
    async (req, res, next) => {
      try {
        res.json(
          await new VoidPaymentUseCase(deps).execute({
            actorId: req.auth!.sub,
            circleId: String(req.params.circleId),
            paymentId: String(req.params.paymentId),
            reason: req.body.reason,
          }),
        );
      } catch (e) {
        next(e);
      }
    },
  );
  router.post('/:circleId/payouts', async (req, res, next) => {
    try {
      res.status(201).json(
        await new RecordPayoutUseCase(deps).execute({
          actorId: req.auth!.sub,
          circleId: String(req.params.circleId),
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  return router;
}
