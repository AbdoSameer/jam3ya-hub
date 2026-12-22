import type { Clock } from '../../src/application/ports/Clock';
import type { IdGenerator } from '../../src/application/ports/IdGenerator';
import type { CircleRepository } from '../../src/application/ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../src/application/ports/repositories/MembershipRepository';
import type { PaymentRepository } from '../../src/application/ports/repositories/PaymentRepository';
import type { PayoutRepository } from '../../src/application/ports/repositories/PayoutRepository';
import type { TurnRepository } from '../../src/application/ports/repositories/TurnRepository';
import type { UserRepository } from '../../src/application/ports/repositories/UserRepository';
import type { Circle } from '../../src/domain/entities/Circle';
import type { Membership } from '../../src/domain/entities/Membership';
import type { Payment } from '../../src/domain/entities/Payment';
import type { Payout } from '../../src/domain/entities/Payout';
import type { Turn } from '../../src/domain/entities/Turn';
import type { User } from '../../src/domain/entities/User';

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

export class InMemoryUserRepository implements UserRepository {
  private readonly items = new Map<string, User>();

  async findById(id: string): Promise<User | null> {
    return this.items.get(id) ?? null;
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

  async save(circle: Circle): Promise<void> {
    this.items.set(circle.id, circle);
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

  async save(payout: Payout): Promise<void> {
    this.items.set(payout.id, payout);
  }

  all(): Payout[] {
    return [...this.items.values()];
  }
}

export interface TestContext {
  users: InMemoryUserRepository;
  circles: InMemoryCircleRepository;
  memberships: InMemoryMembershipRepository;
  turns: InMemoryTurnRepository;
  payments: InMemoryPaymentRepository;
  payouts: InMemoryPayoutRepository;
  clock: FixedClock;
  ids: SequentialIdGenerator;
}

export function createTestContext(): TestContext {
  return {
    users: new InMemoryUserRepository(),
    circles: new InMemoryCircleRepository(),
    memberships: new InMemoryMembershipRepository(),
    turns: new InMemoryTurnRepository(),
    payments: new InMemoryPaymentRepository(),
    payouts: new InMemoryPayoutRepository(),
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
