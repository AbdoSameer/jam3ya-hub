import type { PlatformRole } from '../../../domain/entities/User';
import type { DeadLetterHandler } from '../../../application/ports/DeadLetterHandler';
import type { IdempotencyLock } from '../../../application/ports/IdempotencyLock';
import type { IdempotencyRepository } from '../../../application/ports/IdempotencyRepository';
import type { OutboxRepository } from '../../../application/ports/OutboxRepository';
import type { Clock } from '../../../application/ports/Clock';
import type { IdGenerator } from '../../../application/ports/IdGenerator';
import type { TokenService } from '../../../application/ports/TokenService';
import type { UnitOfWork } from '../../../application/ports/UnitOfWork';
import type { CircleRepository } from '../../../application/ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../../application/ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../../application/ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../../application/ports/repositories/PayoutRepository';
import type { TurnRepository } from '../../../application/ports/repositories/TurnRepository';
import type { UserRepository } from '../../../application/ports/repositories/UserRepository';

/**
 * Shared dependencies for the circle, membership, turn, payment and payout
 * routes. Container builds one object; tests can build it from in-memory fakes.
 */
export interface RouteDependencies {
  tokens: TokenService;
  users: UserRepository;
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  payments: PaymentRepository;
  payouts: PayoutRepository;
  outbox: OutboxRepository;
  idempotency: IdempotencyRepository;
  idempotencyLock: IdempotencyLock;
  unitOfWork: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
}

export interface AdminRouteDependencies {
  tokens: TokenService;
  deadLetters: DeadLetterHandler;
}

export type AccessRole = PlatformRole;
