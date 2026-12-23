import type { Clock } from '../../src/application/ports/Clock';
import type { IdGenerator } from '../../src/application/ports/IdGenerator';
import type { IdempotencyLock } from '../../src/application/ports/IdempotencyLock';
import type {
  IdempotencyRepository,
  SaveIdempotencyRecordInput,
} from '../../src/application/ports/IdempotencyRepository';
import type {
  OutboxEventInput,
  OutboxRepository,
} from '../../src/application/ports/OutboxRepository';
import type { UnitOfWork } from '../../src/application/ports/UnitOfWork';
import type { CircleRepository } from '../../src/application/ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../src/application/ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../src/application/ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../src/application/ports/repositories/PayoutRepository';
import type {
  CreateRefreshTokenInput,
  RefreshTokenRepository,
} from '../../src/application/ports/repositories/RefreshTokenRepository';
import type { TurnRepository } from '../../src/application/ports/repositories/TurnRepository';
import type { UserRepository } from '../../src/application/ports/repositories/UserRepository';
import type { Circle } from '../../src/domain/entities/Circle';
import type { IdempotencyRecord } from '../../src/domain/entities/IdempotencyRecord';
import type { Membership } from '../../src/domain/entities/Membership';
import type { OutboxEvent } from '../../src/domain/entities/OutboxEvent';
import type { Payment } from '../../src/domain/entities/Payment';
import type { Payout } from '../../src/domain/entities/Payout';
import type { RefreshToken } from '../../src/domain/entities/RefreshToken';
import type { Turn } from '../../src/domain/entities/Turn';
import type { User } from '../../src/domain/entities/User';
import { getCorrelationId } from '../../src/infrastructure/observability/requestContext';

export class FixedClock implements Clock {
  private current: Date;

  constructor(now = new Date('2026-01-01T10:00:00.000Z')) {
    this.current = new Date(now.getTime());
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class SequentialIdGenerator implements IdGenerator {
  private count = 0;

  next(): string {
    this.count += 1;
    return `id-${this.count}`;
  }
}

export class ImmediateUnitOfWork implements UnitOfWork {
  async runInTransaction<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
}

export class InMemoryUserRepository implements UserRepository {
  private readonly items = new Map<string, User>();

  async findById(id: string): Promise<User | null> {
    return this.items.get(id) ?? null;
  }

  async findByEmail(email: string): Promise<User | null> {
    for (const user of this.items.values()) {
      if (user.email.toLowerCase() === email.toLowerCase()) {
        return user;
      }
    }
    return null;
  }

  async save(user: User): Promise<void> {
    this.items.set(user.id, user);
  }

  add(user: User): void {
    this.items.set(user.id, user);
  }
}

export class InMemoryCircleRepository implements CircleRepository {
  private readonly items = new Map<string, Circle>();

  async findById(id: string): Promise<Circle | null> {
    return this.items.get(id) ?? null;
  }

  async findActiveWithRemindersEnabled(): Promise<Circle[]> {
    return [...this.items.values()].filter(
      (circle) => circle.status === 'active' && circle.reminderSettings.enabled,
    );
  }

  async save(circle: Circle): Promise<void> {
    this.items.set(circle.id, circle);
  }

  add(circle: Circle): void {
    this.items.set(circle.id, circle);
  }

  all(): Circle[] {
    return [...this.items.values()];
  }
}

export class InMemoryMembershipRepository implements MembershipRepository {
  private readonly items = new Map<string, Membership>();

  async findByCircleAndUser(circleId: string, userId: string): Promise<Membership | null> {
    for (const membership of this.items.values()) {
      if (membership.circleId === circleId && membership.userId === userId) {
        return membership;
      }
    }
    return null;
  }

  async findByCircleId(circleId: string): Promise<Membership[]> {
    return [...this.items.values()].filter((membership) => membership.circleId === circleId);
  }

  async findByIdForCircle(membershipId: string, circleId: string): Promise<Membership | null> {
    const membership = this.items.get(membershipId);
    if (!membership || membership.circleId !== circleId) {
      return null;
    }
    return membership;
  }

  async save(membership: Membership): Promise<void> {
    this.items.set(membership.id, membership);
  }

  removeByCircleAndUser(circleId: string, userId: string): boolean {
    for (const [id, membership] of this.items) {
      if (membership.circleId === circleId && membership.userId === userId) {
        this.items.delete(id);
        return true;
      }
    }
    return false;
  }
}

export class InMemoryTurnRepository implements TurnRepository {
  private readonly items = new Map<string, Turn>();

  async findByIdForCircle(turnId: string, circleId: string): Promise<Turn | null> {
    const turn = this.items.get(turnId);
    if (!turn || turn.circleId !== circleId) {
      return null;
    }
    return turn;
  }

  async findByCircleId(circleId: string): Promise<Turn[]> {
    return [...this.items.values()]
      .filter((turn) => turn.circleId === circleId)
      .sort((left, right) => left.turnOrder - right.turnOrder);
  }

  async replaceForCircle(circleId: string, turns: Turn[]): Promise<void> {
    for (const [id, turn] of this.items) {
      if (turn.circleId === circleId) {
        this.items.delete(id);
      }
    }
    for (const turn of turns) {
      this.items.set(turn.id, turn);
    }
  }
}

export class InMemoryPaymentRepository implements PaymentRepository {
  private readonly items = new Map<string, Payment>();

  async findByIdForCircle(paymentId: string, circleId: string): Promise<Payment | null> {
    const payment = this.items.get(paymentId);
    if (!payment || payment.circleId !== circleId) {
      return null;
    }
    return payment;
  }

  async findConfirmed(
    circleId: string,
    payerTurnId: string,
    cycleNumber: number,
  ): Promise<Payment | null> {
    for (const payment of this.items.values()) {
      if (
        payment.status === 'confirmed' &&
        payment.circleId === circleId &&
        payment.payerTurnId === payerTurnId &&
        payment.cycleNumber === cycleNumber
      ) {
        return payment;
      }
    }
    return null;
  }

  async findConfirmedByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payment[]> {
    return [...this.items.values()].filter(
      (payment) =>
        payment.status === 'confirmed' &&
        payment.circleId === circleId &&
        payment.cycleNumber === cycleNumber,
    );
  }

  async findByCircleId(circleId: string): Promise<Payment[]> {
    return [...this.items.values()]
      .filter((payment) => payment.circleId === circleId)
      .sort((left, right) => {
        if (left.cycleNumber !== right.cycleNumber) {
          return left.cycleNumber - right.cycleNumber;
        }
        return left.recordedAt.getTime() - right.recordedAt.getTime();
      });
  }

  async save(payment: Payment): Promise<void> {
    this.items.set(payment.id, payment);
  }

  all(): Payment[] {
    return [...this.items.values()];
  }
}

export class InMemoryPayoutRepository implements PayoutRepository {
  private readonly items = new Map<string, Payout>();

  async findByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payout | null> {
    for (const payout of this.items.values()) {
      if (payout.circleId === circleId && payout.cycleNumber === cycleNumber) {
        return payout;
      }
    }
    return null;
  }

  async findByCircleId(circleId: string): Promise<Payout[]> {
    return [...this.items.values()]
      .filter((payout) => payout.circleId === circleId)
      .sort((left, right) => left.cycleNumber - right.cycleNumber);
  }

  async save(payout: Payout): Promise<void> {
    this.items.set(payout.id, payout);
  }

  all(): Payout[] {
    return [...this.items.values()];
  }
}

export class InMemoryOutboxRepository implements OutboxRepository {
  private readonly items = new Map<string, OutboxEvent>();
  private count = 0;

  async append(event: OutboxEventInput): Promise<void> {
    this.count += 1;
    const eventId = `event-${this.count}`;
    this.items.set(eventId, {
      eventId,
      type: event.type,
      payload: event.payload,
      correlationId: getCorrelationId() ?? 'system',
      claimedAt: null,
      publishedAt: null,
    });
  }

  async claimNext(now: Date, staleBefore: Date): Promise<OutboxEvent | null> {
    for (const [eventId, event] of this.items) {
      if (event.publishedAt !== null) {
        continue;
      }
      if (event.claimedAt === null || event.claimedAt.getTime() < staleBefore.getTime()) {
        const claimed: OutboxEvent = { ...event, claimedAt: now };
        this.items.set(eventId, claimed);
        return claimed;
      }
    }
    return null;
  }

  async markPublished(eventId: string, publishedAt: Date): Promise<void> {
    const event = this.items.get(eventId);
    if (event && event.publishedAt === null) {
      this.items.set(eventId, { ...event, publishedAt });
    }
  }

  all(): OutboxEvent[] {
    return [...this.items.values()];
  }
}

export class InMemoryIdempotencyRepository implements IdempotencyRepository {
  private readonly items = new Map<string, IdempotencyRecord>();
  private static key(userId: string, route: string, key: string): string {
    return `${userId}\u0000${route}\u0000${key}`;
  }

  async find(
    userId: string,
    route: string,
    key: string,
    now: Date,
  ): Promise<IdempotencyRecord | null> {
    const record = this.items.get(InMemoryIdempotencyRepository.key(userId, route, key));
    if (!record || record.expiresAt.getTime() <= now.getTime()) {
      return null;
    }
    return record;
  }

  async save(input: SaveIdempotencyRecordInput): Promise<void> {
    this.items.set(InMemoryIdempotencyRepository.key(input.userId, input.route, input.key), {
      userId: input.userId,
      route: input.route,
      key: input.key,
      requestHash: input.requestHash,
      response: input.response,
      expiresAt: input.expiresAt,
    });
  }

  all(): IdempotencyRecord[] {
    return [...this.items.values()];
  }
}

export class InMemoryIdempotencyLock implements IdempotencyLock {
  private readonly locks = new Map<string, { token: string; expiresAt: number }>();
  private count = 0;

  async acquire(key: string, ttlMs: number): Promise<string | null> {
    const now = Date.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > now) {
      return null;
    }
    this.count += 1;
    const token = `lock-token-${this.count}`;
    this.locks.set(key, { token, expiresAt: now + ttlMs });
    return token;
  }

  async release(key: string, token: string): Promise<void> {
    if (this.locks.get(key)?.token === token) {
      this.locks.delete(key);
    }
  }

  lockedKeys(): string[] {
    return [...this.locks.keys()];
  }
}

export class InMemoryRefreshTokenRepository implements RefreshTokenRepository {
  private readonly items = new Map<string, RefreshToken>();

  async create(input: CreateRefreshTokenInput): Promise<void> {
    this.items.set(input.tokenHash, {
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: new Date(input.expiresAt.getTime()),
      revokedAt: null,
    });
  }

  async rotate(tokenHash: string, now: Date): Promise<RefreshToken | null> {
    const token = this.items.get(tokenHash);
    if (!token || token.revokedAt !== null || token.expiresAt.getTime() <= now.getTime()) {
      return null;
    }
    this.items.set(tokenHash, { ...token, revokedAt: new Date(now.getTime()) });
    return token;
  }

  async revoke(tokenHash: string, now: Date): Promise<void> {
    const token = this.items.get(tokenHash);
    if (token && token.revokedAt === null) {
      this.items.set(tokenHash, { ...token, revokedAt: new Date(now.getTime()) });
    }
  }

  all(): RefreshToken[] {
    return [...this.items.values()];
  }
}

export interface TestContext {
  users: InMemoryUserRepository;
  refreshTokens: InMemoryRefreshTokenRepository;
  circles: InMemoryCircleRepository;
  memberships: InMemoryMembershipRepository;
  turns: InMemoryTurnRepository;
  payments: InMemoryPaymentRepository;
  payouts: InMemoryPayoutRepository;
  outbox: InMemoryOutboxRepository;
  idempotency: InMemoryIdempotencyRepository;
  idempotencyLock: InMemoryIdempotencyLock;
  unitOfWork: ImmediateUnitOfWork;
  clock: FixedClock;
  ids: SequentialIdGenerator;
}

export function createTestContext(): TestContext {
  return {
    users: new InMemoryUserRepository(),
    refreshTokens: new InMemoryRefreshTokenRepository(),
    circles: new InMemoryCircleRepository(),
    memberships: new InMemoryMembershipRepository(),
    turns: new InMemoryTurnRepository(),
    payments: new InMemoryPaymentRepository(),
    payouts: new InMemoryPayoutRepository(),
    outbox: new InMemoryOutboxRepository(),
    idempotency: new InMemoryIdempotencyRepository(),
    idempotencyLock: new InMemoryIdempotencyLock(),
    unitOfWork: new ImmediateUnitOfWork(),
    clock: new FixedClock(),
    ids: new SequentialIdGenerator(),
  };
}

export function makeUser(id: string, overrides: Partial<User> = {}): User {
  const now = new Date('2025-12-01T00:00:00.000Z');
  return {
    id,
    email: `${id}@jam3ya.test`,
    passwordHash: 'stored-hash',
    platformRole: 'user',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
