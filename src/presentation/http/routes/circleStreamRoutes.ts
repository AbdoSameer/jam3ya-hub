import { Router } from 'express';

import type { TokenService } from '../../../application/ports/TokenService';
import { authGuard } from '../middlewares/auth';
import type { SseGateway } from '../realtime/sseGateway';

export interface CircleStreamRouteDependencies {
  tokens: TokenService;
  gateway: SseGateway;
}

export function createCircleStreamRouter(deps: CircleStreamRouteDependencies): Router {
  const router = Router();
  router.get('/:circleId/stream', authGuard(deps.tokens), deps.gateway.handler());
  return router;
}
