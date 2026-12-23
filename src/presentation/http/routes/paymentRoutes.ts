import { Router } from 'express';
import { z } from 'zod';

import { CloseCycleUseCase } from '../../../application/use-cases/circles/CloseCycleUseCase';
import { RecordPaymentUseCase } from '../../../application/use-cases/payments/RecordPaymentUseCase';
import { VoidPaymentUseCase } from '../../../application/use-cases/payments/VoidPaymentUseCase';
import { RecordPayoutUseCase } from '../../../application/use-cases/payouts/RecordPayoutUseCase';
import { authGuard } from '../middlewares/auth';
import { requireIdempotency } from '../middlewares/idempotency';
import { validateBody } from '../middlewares/validation';
import type { RouteDependencies } from './routeDependencies';

const paymentSchema = z
  .object({
    payerTurnId: z.string().min(1),
    cycleNumber: z.number().int().positive(),
    amount: z.number().int().positive(),
  })
  .strict();

const voidPaymentSchema = z
  .object({
    reason: z.string().min(1).max(500),
  })
  .strict();

export type PaymentRouteDependencies = RouteDependencies;

export function createPaymentRouter(deps: PaymentRouteDependencies): Router {
  const router = Router();
  const idempotency = requireIdempotency({ lock: deps.idempotencyLock });

  router.use(authGuard(deps.tokens));

  router.post(
    '/:circleId/payments',
    validateBody(paymentSchema),
    idempotency,
    async (request, response, next) => {
      try {
        const result = await new RecordPaymentUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
          payerTurnId: request.body.payerTurnId as string,
          cycleNumber: request.body.cycleNumber as number,
          amount: request.body.amount as number,
          idempotency: request.idempotency,
        });
        response.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/:circleId/payments/:paymentId/void',
    validateBody(voidPaymentSchema),
    idempotency,
    async (request, response, next) => {
      try {
        const result = await new VoidPaymentUseCase(deps).execute({
          actorId: request.auth!.sub,
          circleId: String(request.params.circleId),
          paymentId: String(request.params.paymentId),
          reason: request.body.reason as string,
          idempotency: request.idempotency,
        });
        response.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post('/:circleId/payouts', idempotency, async (request, response, next) => {
    try {
      const result = await new RecordPayoutUseCase(deps).execute({
        actorId: request.auth!.sub,
        circleId: String(request.params.circleId),
        idempotency: request.idempotency,
      });
      response.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/:circleId/close-cycle', idempotency, async (request, response, next) => {
    try {
      const result = await new CloseCycleUseCase(deps).execute({
        actorId: request.auth!.sub,
        circleId: String(request.params.circleId),
        idempotency: request.idempotency,
      });
      response.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
