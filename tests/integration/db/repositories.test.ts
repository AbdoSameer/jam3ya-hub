import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Circle } from '../../../src/domain/entities/Circle';
import type { Membership } from '../../../src/domain/entities/Membership';
import type { Payment } from '../../../src/domain/entities/Payment';
import type { Payout } from '../../../src/domain/entities/Payout';
import type { Turn } from '../../../src/domain/entities/Turn';
import { Money } from '../../../src/domain/value-objects/Money';
import {
  CircleModel,
  PaymentModel,
  PayoutModel,
  UserModel,
} from '../../../src/infrastructure/db/models';
import { MongoUnitOfWork } from '../../../src/infrastructure/db/mongoUnitOfWork';
import { MongoCircleRepository } from '../../../src/infrastructure/db/repositories/MongoCircleRepository';
import { MongoMembershipRepository } from '../../../src/infrastructure/db/repositories/MongoMembershipRepository';
import { MongoPaymentRepository } from '../../../src/infrastructure/db/repositories/MongoPaymentRepository';
import { MongoPayoutRepository } from '../../../src/infrastructure/db/repositories/MongoPayoutRepository';
import { MongoTurnRepository } from '../../../src/infrastructure/db/repositories/MongoTurnRepository';
import { MongoUserRepository } from '../../../src/infrastructure/db/repositories/MongoUserRepository';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

const NOW = new Date('2026-01-01T10:00:00.000Z');
const LATER = new Date('2026-01-02T11:30:00.000Z');
const MALFORMED_IDS = ['', 'not-an-object-id', '123456789012', 'zzzzzzzzzzzzzzzzzzzzzzzz'];

function oid(): string {
  return new Types.ObjectId().toHexString();
}

function makeCircle(overrides: Partial<Circle> = {}): Circle {
  return {
    id: oid(),
    name: 'Family circle',
    contributionAmount: Money.fromPiasters(15000),
    frequency: 'monthly',
    startDate: new Date('2026-03-10T16:00:00.000Z'),
    status: 'draft',
    currentCycle: 0,
    reminderSettings: { enabled: true, daysBeforeDue: 3 },
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeMembership(
  circleId: string,
  userId: string,
  overrides: Partial<Membership> = {},
): Membership {
  return {
    id: oid(),
    circleId,
    userId,
    role: 'member',
    createdAt: NOW,
    ...overrides,
  };
}

function makeTurn(
  circleId: string,
  membershipId: string,
  turnOrder: number,
  overrides: Partial<Turn> = {},
): Turn {
  return {
    id: oid(),
    circleId,
    membershipId,
    turnOrder,
    createdAt: NOW,
    ...overrides,
  };
}

function makePayment(
  circleId: string,
  payerTurnId: string,
  overrides: Partial<Payment> = {},
): Payment {
  return {
    id: oid(),
    circleId,
    payerTurnId,
    cycleNumber: 1,
    amount: Money.fromPiasters(15000),
    status: 'confirmed',
    recordedBy: oid(),
    recordedAt: NOW,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
    ...overrides,
  };
}

function makePayout(
  circleId: string,
  cycleNumber: number,
  overrides: Partial<Payout> = {},
): Payout {
  return {
    id: oid(),
    circleId,
    cycleNumber,
    recipientTurnId: oid(),
    amount: Money.fromPiasters(45000),
    recordedBy: oid(),
    recordedAt: NOW,
    ...overrides,
  };
}

describe('Mongo repositories', () => {
  let mongo: MongoTestDb;
  let unitOfWork: MongoUnitOfWork;
  let users: MongoUserRepository;
  let circles: MongoCircleRepository;
  let memberships: MongoMembershipRepository;
  let turns: MongoTurnRepository;
  let payments: MongoPaymentRepository;
  let payouts: MongoPayoutRepository;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    unitOfWork = new MongoUnitOfWork();
    users = new MongoUserRepository();
    circles = new MongoCircleRepository();
    memberships = new MongoMembershipRepository();
    turns = new MongoTurnRepository(unitOfWork);
    payments = new MongoPaymentRepository();
    payouts = new MongoPayoutRepository();
  });

  beforeEach(async () => {
    await mongo.clear();
  });

  afterAll(async () => {
    await mongo.stop();
  });

  describe('MongoUserRepository', () => {
    it('loads a user including the password hash selected by the schema', async () => {
      const user = {
        _id: new Types.ObjectId(),
        email: 'sara@jam3ya.test',
        passwordHash: '$argon2id$stored-hash',
        platformRole: 'admin' as const,
        createdAt: NOW,
        updatedAt: NOW,
      };
      await UserModel.create(user);

      const found = await users.findById(user._id.toHexString());

      expect(found).toEqual({
        id: user._id.toHexString(),
        email: user.email,
        passwordHash: user.passwordHash,
        platformRole: 'admin',
        createdAt: NOW,
        updatedAt: NOW,
      });
      expect(found?.createdAt).toBeInstanceOf(Date);
    });

    it('returns null for unknown or malformed user ids', async () => {
      expect(await users.findById(oid())).toBeNull();
      for (const id of MALFORMED_IDS) {
        expect(await users.findById(id)).toBeNull();
      }
    });
  });

  describe('MongoCircleRepository', () => {
    it('round-trips a circle and updates it in place on save', async () => {
      const circle = makeCircle();
      await circles.save(circle);

      const loaded = await circles.findById(circle.id);
      expect(loaded).toEqual(circle);
      expect(loaded?.contributionAmount).toBeInstanceOf(Money);
      expect(loaded?.startDate).toBeInstanceOf(Date);

      const updated: Circle = {
        ...circle,
        name: 'Updated circle',
        contributionAmount: Money.fromPiasters(25000),
        frequency: 'weekly',
        status: 'active',
        currentCycle: 1,
        reminderSettings: { enabled: false, daysBeforeDue: 0 },
        updatedAt: LATER,
      };
      await circles.save(updated);

      expect(await circles.findById(circle.id)).toEqual(updated);
      expect(await CircleModel.countDocuments({ _id: circle.id })).toBe(1);
    });

    it('returns null for unknown or malformed circle ids', async () => {
      expect(await circles.findById(oid())).toBeNull();
      for (const id of MALFORMED_IDS) {
        expect(await circles.findById(id)).toBeNull();
      }
    });

    it('maps a stored invalid contribution amount to an internal error', async () => {
      const circleId = new Types.ObjectId();
      await CircleModel.collection.insertOne({
        _id: circleId,
        name: 'Corrupt circle',
        contributionAmount: 0,
        frequency: 'monthly',
        startDate: NOW,
        status: 'draft',
        currentCycle: 0,
        reminderSettings: { enabled: false, daysBeforeDue: 0 },
        createdAt: NOW,
        updatedAt: NOW,
      });

      await expect(circles.findById(circleId.toHexString())).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Stored monetary amount is invalid',
      });
    });
  });

  describe('MongoMembershipRepository', () => {
    it('finds memberships by circle and user and scopes document lookups by circle', async () => {
      const circleA = oid();
      const circleB = oid();
      const memberA = makeMembership(circleA, oid());
      const memberB = makeMembership(circleA, oid());
      const memberInOtherCircle = makeMembership(circleB, memberA.userId);
      await memberships.save(memberA);
      await memberships.save(memberB);
      await memberships.save(memberInOtherCircle);

      expect(await memberships.findByCircleAndUser(circleA, memberA.userId)).toEqual(memberA);
      expect(await memberships.findByCircleAndUser(circleB, memberA.userId)).toEqual(
        memberInOtherCircle,
      );
      expect(await memberships.findByCircleAndUser(circleA, oid())).toBeNull();
      expect(await memberships.findByIdForCircle(memberA.id, circleA)).toEqual(memberA);
      expect(await memberships.findByIdForCircle(memberA.id, circleB)).toBeNull();

      const circleAMembers = await memberships.findByCircleId(circleA);
      expect(circleAMembers).toHaveLength(2);
      expect(circleAMembers).toEqual(expect.arrayContaining([memberA, memberB]));
    });

    it('updates a membership in place and rejects a duplicate circle and user pair', async () => {
      const circleId = oid();
      const userId = oid();
      const membership = makeMembership(circleId, userId);
      await memberships.save(membership);

      const promoted: Membership = { ...membership, role: 'organizer' };
      await memberships.save(promoted);
      expect(await memberships.findByIdForCircle(membership.id, circleId)).toEqual(promoted);

      await expect(memberships.save(makeMembership(circleId, userId))).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'User is already a member of this circle',
      });
    });

    it('returns null or an empty list for unknown or malformed ids', async () => {
      expect(await memberships.findByCircleAndUser(oid(), oid())).toBeNull();
      expect(await memberships.findByIdForCircle(oid(), oid())).toBeNull();
      expect(await memberships.findByCircleId(oid())).toEqual([]);
      for (const id of MALFORMED_IDS) {
        expect(await memberships.findByCircleAndUser(id, oid())).toBeNull();
        expect(await memberships.findByIdForCircle(id, id)).toBeNull();
        expect(await memberships.findByCircleId(id)).toEqual([]);
      }
    });

    it('rejects malformed ids on save', async () => {
      await expect(
        memberships.save(makeMembership(oid(), oid(), { id: 'not-an-object-id' })),
      ).rejects.toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
    });
  });

  describe('MongoTurnRepository', () => {
    it('replaces turns for one circle, returns them ordered and scopes lookups', async () => {
      const circleId = oid();
      const otherCircleId = oid();
      const first = makeTurn(circleId, oid(), 1);
      const second = makeTurn(circleId, oid(), 2);
      const third = makeTurn(circleId, oid(), 3);
      const otherCircleTurn = makeTurn(otherCircleId, oid(), 1);

      await turns.replaceForCircle(otherCircleId, [otherCircleTurn]);
      await turns.replaceForCircle(circleId, [third, first, second]);

      expect(await turns.findByCircleId(circleId)).toEqual([first, second, third]);
      expect(await turns.findByCircleId(otherCircleId)).toEqual([otherCircleTurn]);
      expect(await turns.findByIdForCircle(second.id, circleId)).toEqual(second);
      expect(await turns.findByIdForCircle(second.id, otherCircleId)).toBeNull();

      const replacement = makeTurn(circleId, oid(), 1);
      await turns.replaceForCircle(circleId, [replacement]);
      expect(await turns.findByCircleId(circleId)).toEqual([replacement]);
      expect(await turns.findByIdForCircle(first.id, circleId)).toBeNull();
      expect(await turns.findByCircleId(otherCircleId)).toEqual([otherCircleTurn]);

      await turns.replaceForCircle(circleId, []);
      expect(await turns.findByCircleId(circleId)).toEqual([]);
      expect(await turns.findByCircleId(otherCircleId)).toEqual([otherCircleTurn]);
    });

    it('rolls back the replacement when the new turns contain a duplicate order', async () => {
      const circleId = oid();
      const existing = [makeTurn(circleId, oid(), 1), makeTurn(circleId, oid(), 2)];
      await turns.replaceForCircle(circleId, existing);

      await expect(
        turns.replaceForCircle(circleId, [
          makeTurn(circleId, oid(), 1),
          makeTurn(circleId, oid(), 1),
        ]),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'A turn with this order already exists in the circle',
      });

      expect(await turns.findByCircleId(circleId)).toEqual(existing);
    });

    it('rejects turns that belong to another circle', async () => {
      const circleId = oid();
      await expect(
        turns.replaceForCircle(circleId, [makeTurn(oid(), oid(), 1)]),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'BAD_REQUEST',
        message: 'Every turn must belong to the circle being replaced',
      });
      expect(await turns.findByCircleId(circleId)).toEqual([]);
    });

    it('validates new turns and keeps the existing set when validation fails', async () => {
      const circleId = oid();
      const existing = [makeTurn(circleId, oid(), 1), makeTurn(circleId, oid(), 2)];
      await turns.replaceForCircle(circleId, existing);

      await expect(
        turns.replaceForCircle(circleId, [makeTurn(circleId, oid(), 0)]),
      ).rejects.toMatchObject({ name: 'ValidationError' });
      expect(await turns.findByCircleId(circleId)).toEqual(existing);
    });

    it('returns null or an empty list for unknown or malformed ids', async () => {
      expect(await turns.findByIdForCircle(oid(), oid())).toBeNull();
      expect(await turns.findByCircleId(oid())).toEqual([]);
      for (const id of MALFORMED_IDS) {
        expect(await turns.findByIdForCircle(id, oid())).toBeNull();
        expect(await turns.findByCircleId(id)).toEqual([]);
      }
    });
  });

  describe('MongoPaymentRepository', () => {
    it('finds confirmed payments scoped by circle, turn and cycle', async () => {
      const circleId = oid();
      const otherCircleId = oid();
      const turnOne = oid();
      const turnTwo = oid();
      const first = makePayment(circleId, turnOne, { cycleNumber: 1 });
      const second = makePayment(circleId, turnTwo, { cycleNumber: 1 });
      const nextCycle = makePayment(circleId, turnOne, { cycleNumber: 2 });
      const otherCircle = makePayment(otherCircleId, turnOne, { cycleNumber: 1 });
      for (const payment of [first, second, nextCycle, otherCircle]) {
        await payments.save(payment);
      }

      expect(await payments.findByIdForCircle(first.id, circleId)).toEqual(first);
      expect(await payments.findByIdForCircle(first.id, otherCircleId)).toBeNull();
      expect(await payments.findConfirmed(circleId, turnOne, 1)).toEqual(first);
      expect(await payments.findConfirmed(circleId, turnOne, 2)).toEqual(nextCycle);
      expect(await payments.findConfirmed(circleId, turnTwo, 1)).toEqual(second);
      expect(await payments.findConfirmed(otherCircleId, turnTwo, 1)).toBeNull();

      const cycleOnePayments = await payments.findConfirmedByCircleAndCycle(circleId, 1);
      expect(cycleOnePayments).toHaveLength(2);
      expect(cycleOnePayments).toEqual(expect.arrayContaining([first, second]));
      expect(await payments.findConfirmedByCircleAndCycle(otherCircleId, 1)).toEqual([otherCircle]);
    });

    it('keeps a voided payment and allows a new confirmed payment for the same key', async () => {
      const circleId = oid();
      const payerTurnId = oid();
      const first = makePayment(circleId, payerTurnId);
      await payments.save(first);

      const voided: Payment = {
        ...first,
        status: 'voided',
        voidedBy: oid(),
        voidedAt: LATER,
        voidReason: 'Recorded for the wrong turn',
      };
      await payments.save(voided);

      expect(await payments.findConfirmed(circleId, payerTurnId, 1)).toBeNull();
      expect(await payments.findConfirmedByCircleAndCycle(circleId, 1)).toEqual([]);
      expect(await payments.findByIdForCircle(first.id, circleId)).toEqual(voided);

      const replacement = makePayment(circleId, payerTurnId);
      await payments.save(replacement);

      expect(await payments.findConfirmed(circleId, payerTurnId, 1)).toEqual(replacement);
      expect(await payments.findConfirmedByCircleAndCycle(circleId, 1)).toEqual([replacement]);
      expect(
        await PaymentModel.countDocuments({
          circleId,
          payerTurnId,
          cycleNumber: 1,
        }),
      ).toBe(2);
    });

    it('translates a duplicate confirmed payment into a conflict', async () => {
      const circleId = oid();
      const payerTurnId = oid();
      await payments.save(makePayment(circleId, payerTurnId));

      await expect(payments.save(makePayment(circleId, payerTurnId))).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'A confirmed payment already exists for this turn and cycle',
      });
      expect(await PaymentModel.countDocuments({ circleId, payerTurnId, cycleNumber: 1 })).toBe(1);
    });

    it('returns null or an empty list for unknown or malformed ids', async () => {
      expect(await payments.findByIdForCircle(oid(), oid())).toBeNull();
      expect(await payments.findConfirmed(oid(), oid(), 1)).toBeNull();
      expect(await payments.findConfirmedByCircleAndCycle(oid(), 1)).toEqual([]);
      for (const id of MALFORMED_IDS) {
        expect(await payments.findByIdForCircle(id, oid())).toBeNull();
        expect(await payments.findConfirmed(id, oid(), 1)).toBeNull();
        expect(await payments.findConfirmedByCircleAndCycle(id, 1)).toEqual([]);
      }
    });

    it('maps an invalid stored piasters amount to an internal error', async () => {
      const paymentId = new Types.ObjectId();
      const circleId = new Types.ObjectId();
      await PaymentModel.collection.insertOne({
        _id: paymentId,
        circleId,
        payerTurnId: new Types.ObjectId(),
        cycleNumber: 1,
        amount: 99.5,
        status: 'confirmed',
        recordedBy: new Types.ObjectId(),
        recordedAt: NOW,
        voidedBy: null,
        voidedAt: null,
        voidReason: null,
      });

      await expect(
        payments.findByIdForCircle(paymentId.toHexString(), circleId.toHexString()),
      ).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Stored monetary amount is invalid',
      });
    });
  });

  describe('MongoPayoutRepository', () => {
    it('persists payouts and scopes lookups by circle and cycle', async () => {
      const circleId = oid();
      const otherCircleId = oid();
      const first = makePayout(circleId, 1);
      const second = makePayout(circleId, 2);
      const otherCircle = makePayout(otherCircleId, 1);
      for (const payout of [first, second, otherCircle]) {
        await payouts.save(payout);
      }

      expect(await payouts.findByCircleAndCycle(circleId, 1)).toEqual(first);
      expect(await payouts.findByCircleAndCycle(circleId, 2)).toEqual(second);
      expect(await payouts.findByCircleAndCycle(otherCircleId, 1)).toEqual(otherCircle);
      expect(await payouts.findByCircleAndCycle(circleId, 3)).toBeNull();
    });

    it('translates a duplicate payout for a circle and cycle into a conflict', async () => {
      const circleId = oid();
      await payouts.save(makePayout(circleId, 1));

      await expect(payouts.save(makePayout(circleId, 1))).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'A payout has already been recorded for this cycle',
      });
      expect(await PayoutModel.countDocuments({ circleId, cycleNumber: 1 })).toBe(1);
    });

    it('returns null for unknown or malformed circle ids', async () => {
      expect(await payouts.findByCircleAndCycle(oid(), 1)).toBeNull();
      for (const id of MALFORMED_IDS) {
        expect(await payouts.findByCircleAndCycle(id, 1)).toBeNull();
      }
    });

    it('validates fields on upsert and keeps the existing payout unchanged', async () => {
      const circleId = oid();
      const payout = makePayout(circleId, 1);
      await payouts.save(payout);

      await expect(payouts.save({ ...payout, cycleNumber: 0 })).rejects.toMatchObject({
        name: 'ValidationError',
      });
      expect(await payouts.findByCircleAndCycle(circleId, 1)).toEqual(payout);
      expect(await PayoutModel.countDocuments()).toBe(1);
    });

    it('maps a stored invalid payout amount to an internal error', async () => {
      const payoutId = new Types.ObjectId();
      const circleId = new Types.ObjectId();
      await PayoutModel.collection.insertOne({
        _id: payoutId,
        circleId,
        cycleNumber: 1,
        recipientTurnId: new Types.ObjectId(),
        amount: 10.5,
        recordedBy: new Types.ObjectId(),
        recordedAt: NOW,
      });

      await expect(payouts.findByCircleAndCycle(circleId.toHexString(), 1)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Stored monetary amount is invalid',
      });
    });
  });
});
