import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  CircleModel,
  IdempotencyRecordModel,
  MembershipModel,
  OutboxEventModel,
  PaymentModel,
  PayoutModel,
  RefreshTokenModel,
  TurnModel,
  UserModel,
  type CircleRecord,
  type IdempotencyRecordData,
  type MembershipRecord,
  type OutboxEventRecord,
  type PaymentRecord,
  type PayoutRecord,
  type RefreshTokenRecord,
  type TurnRecord,
  type UserRecord,
} from '../../../src/infrastructure/db/models';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

const NOW = new Date('2026-01-01T10:00:00.000Z');

function newUser(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    _id: new Types.ObjectId(),
    email: `user-${new Types.ObjectId().toHexString()}@jam3ya.test`,
    passwordHash: '$argon2id$stored-hash',
    platformRole: 'user',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function newRefreshToken(overrides: Partial<RefreshTokenRecord> = {}): RefreshTokenRecord {
  return {
    _id: new Types.ObjectId(),
    userId: new Types.ObjectId(),
    tokenHash: `hash-${new Types.ObjectId().toHexString()}`,
    expiresAt: new Date('2026-02-01T10:00:00.000Z'),
    revokedAt: null,
    ...overrides,
  };
}

function newCircle(overrides: Partial<CircleRecord> = {}): CircleRecord {
  return {
    _id: new Types.ObjectId(),
    name: 'Family circle',
    contributionAmount: 15000,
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

function newMembership(overrides: Partial<MembershipRecord> = {}): MembershipRecord {
  return {
    _id: new Types.ObjectId(),
    circleId: new Types.ObjectId(),
    userId: new Types.ObjectId(),
    role: 'member',
    createdAt: NOW,
    ...overrides,
  };
}

function newTurn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    _id: new Types.ObjectId(),
    circleId: new Types.ObjectId(),
    membershipId: new Types.ObjectId(),
    turnOrder: 1,
    createdAt: NOW,
    ...overrides,
  };
}

function newPayment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    _id: new Types.ObjectId(),
    circleId: new Types.ObjectId(),
    payerTurnId: new Types.ObjectId(),
    cycleNumber: 1,
    amount: 15000,
    status: 'confirmed',
    recordedBy: new Types.ObjectId(),
    recordedAt: NOW,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
    ...overrides,
  };
}

function newPayout(overrides: Partial<PayoutRecord> = {}): PayoutRecord {
  return {
    _id: new Types.ObjectId(),
    circleId: new Types.ObjectId(),
    cycleNumber: 1,
    recipientTurnId: new Types.ObjectId(),
    amount: 45000,
    recordedBy: new Types.ObjectId(),
    recordedAt: NOW,
    ...overrides,
  };
}

function newOutboxEvent(overrides: Partial<OutboxEventRecord> = {}): OutboxEventRecord {
  return {
    _id: new Types.ObjectId(),
    eventId: new Types.ObjectId().toHexString(),
    type: 'payment.recorded',
    payload: { paymentId: new Types.ObjectId().toHexString(), amount: 15000 },
    correlationId: new Types.ObjectId().toHexString(),
    claimedAt: null,
    publishedAt: null,
    ...overrides,
  };
}

function newIdempotencyRecord(
  overrides: Partial<IdempotencyRecordData> = {},
): IdempotencyRecordData {
  return {
    _id: new Types.ObjectId(),
    userId: new Types.ObjectId(),
    route: 'POST /api/v1/circles/:circleId/payments',
    key: new Types.ObjectId().toHexString(),
    requestHash: 'request-hash',
    response: { statusCode: 201, body: { id: new Types.ObjectId().toHexString() } },
    expiresAt: new Date('2026-01-02T10:00:00.000Z'),
    ...overrides,
  };
}

describe('MongoDB models', () => {
  let mongo: MongoTestDb;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
  });

  beforeEach(async () => {
    await mongo.clear();
  });

  afterAll(async () => {
    await mongo.stop();
  });

  describe('indexes', () => {
    it('creates unique indexes on identity, membership, turns and payouts', async () => {
      await expect(UserModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'users_email_unique',
          key: { email: 1 },
          unique: true,
        }),
      );
      await expect(RefreshTokenModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'refresh_tokens_token_hash_unique',
          key: { tokenHash: 1 },
          unique: true,
        }),
      );
      await expect(MembershipModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'memberships_circle_user_unique',
          key: { circleId: 1, userId: 1 },
          unique: true,
        }),
      );
      await expect(TurnModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'turns_circle_order_unique',
          key: { circleId: 1, turnOrder: 1 },
          unique: true,
        }),
      );
      await expect(PayoutModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'payouts_circle_cycle_unique',
          key: { circleId: 1, cycleNumber: 1 },
          unique: true,
        }),
      );
    });

    it('creates a partial unique index that only guards confirmed payments', async () => {
      const indexes = await PaymentModel.collection.indexes();

      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: 'payments_confirmed_turn_cycle_unique',
          key: { circleId: 1, payerTurnId: 1, cycleNumber: 1 },
          unique: true,
          partialFilterExpression: { status: 'confirmed' },
        }),
      );
      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: 'payments_confirmed_circle_cycle',
          key: { circleId: 1, cycleNumber: 1 },
          partialFilterExpression: { status: 'confirmed' },
        }),
      );
    });

    it('creates idempotency uniqueness, TTL and outbox indexes', async () => {
      await expect(IdempotencyRecordModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'idempotency_records_user_route_key_unique',
          key: { userId: 1, route: 1, key: 1 },
          unique: true,
        }),
      );
      await expect(IdempotencyRecordModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'idempotency_records_expires_at_ttl',
          key: { expiresAt: 1 },
          expireAfterSeconds: 0,
        }),
      );
      await expect(OutboxEventModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'outbox_events_event_id_unique',
          key: { eventId: 1 },
          unique: true,
        }),
      );
      await expect(OutboxEventModel.collection.indexes()).resolves.toContainEqual(
        expect.objectContaining({
          name: 'outbox_events_pending',
          key: { publishedAt: 1, claimedAt: 1 },
        }),
      );
    });
  });

  describe('uniqueness', () => {
    it('rejects duplicate user emails', async () => {
      const first = newUser({ email: 'duplicate@jam3ya.test' });
      const second = newUser({ email: 'duplicate@jam3ya.test' });

      await UserModel.create(first);

      await expect(UserModel.create(second)).rejects.toMatchObject({ code: 11000 });
    });

    it('rejects duplicate refresh token hashes but allows several tokens per user', async () => {
      const userId = new Types.ObjectId();
      await RefreshTokenModel.create(newRefreshToken({ userId, tokenHash: 'same-hash' }));

      await expect(
        RefreshTokenModel.create(newRefreshToken({ userId, tokenHash: 'same-hash' })),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(
        RefreshTokenModel.create(newRefreshToken({ userId, tokenHash: 'other-hash' })),
      ).resolves.toMatchObject({ tokenHash: 'other-hash' });
    });

    it('rejects duplicate membership for the same circle and user', async () => {
      const circleId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      await MembershipModel.create(newMembership({ circleId, userId }));

      await expect(
        MembershipModel.create(newMembership({ circleId, userId })),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(
        MembershipModel.create(newMembership({ circleId, userId: new Types.ObjectId() })),
      ).resolves.toBeDefined();
    });

    it('rejects duplicate turn order in the same circle but allows it in another circle', async () => {
      const circleId = new Types.ObjectId();
      await TurnModel.create(newTurn({ circleId, turnOrder: 1 }));

      await expect(TurnModel.create(newTurn({ circleId, turnOrder: 1 }))).rejects.toMatchObject({
        code: 11000,
      });
      await expect(
        TurnModel.create(newTurn({ circleId: new Types.ObjectId(), turnOrder: 1 })),
      ).resolves.toBeDefined();
    });

    it('rejects duplicate confirmed payments for the same turn and cycle', async () => {
      const circleId = new Types.ObjectId();
      const payerTurnId = new Types.ObjectId();
      await PaymentModel.create(newPayment({ circleId, payerTurnId, cycleNumber: 1 }));

      await expect(
        PaymentModel.create(newPayment({ circleId, payerTurnId, cycleNumber: 1 })),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(
        PaymentModel.create(newPayment({ circleId, payerTurnId, cycleNumber: 2 })),
      ).resolves.toBeDefined();
      await expect(
        PaymentModel.create(
          newPayment({ circleId, payerTurnId: new Types.ObjectId(), cycleNumber: 1 }),
        ),
      ).resolves.toBeDefined();
    });

    it('allows a new confirmed payment after the previous one for the same key was voided', async () => {
      const circleId = new Types.ObjectId();
      const payerTurnId = new Types.ObjectId();
      const voided = await PaymentModel.create(
        newPayment({
          circleId,
          payerTurnId,
          cycleNumber: 1,
          status: 'voided',
          voidedBy: new Types.ObjectId(),
          voidedAt: NOW,
          voidReason: 'Recorded for the wrong turn',
        }),
      );

      await expect(
        PaymentModel.create(newPayment({ circleId, payerTurnId, cycleNumber: 1 })),
      ).resolves.toBeDefined();
      await expect(
        PaymentModel.create(
          newPayment({
            circleId,
            payerTurnId,
            cycleNumber: 1,
            status: 'voided',
            voidedBy: new Types.ObjectId(),
            voidedAt: NOW,
            voidReason: 'Second voided record',
          }),
        ),
      ).resolves.toBeDefined();
      expect(voided.status).toBe('voided');
    });

    it('rejects duplicate payouts for the same circle and cycle', async () => {
      const circleId = new Types.ObjectId();
      await PayoutModel.create(newPayout({ circleId, cycleNumber: 1 }));

      await expect(
        PayoutModel.create(newPayout({ circleId, cycleNumber: 1 })),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(
        PayoutModel.create(newPayout({ circleId, cycleNumber: 2 })),
      ).resolves.toBeDefined();
    });

    it('rejects duplicate outbox event ids', async () => {
      const eventId = new Types.ObjectId().toHexString();
      await OutboxEventModel.create(newOutboxEvent({ eventId }));

      await expect(OutboxEventModel.create(newOutboxEvent({ eventId }))).rejects.toMatchObject({
        code: 11000,
      });
    });

    it('rejects duplicate idempotency keys for the same user and route', async () => {
      const userId = new Types.ObjectId();
      const route = 'POST /api/v1/circles/:circleId/payments';
      const key = 'idempotency-key-1';
      await IdempotencyRecordModel.create(newIdempotencyRecord({ userId, route, key }));

      await expect(
        IdempotencyRecordModel.create(newIdempotencyRecord({ userId, route, key })),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(
        IdempotencyRecordModel.create(
          newIdempotencyRecord({ userId, route: 'POST /api/v1/payouts', key }),
        ),
      ).resolves.toBeDefined();
      await expect(
        IdempotencyRecordModel.create(
          newIdempotencyRecord({ userId: new Types.ObjectId(), route, key }),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('validation and field selection', () => {
    it('hides password hashes by default and returns them only when explicitly selected', async () => {
      const user = await UserModel.create(newUser({ passwordHash: 'secret-hash' }));

      const hidden = await UserModel.findById(user._id).lean<UserRecord>().exec();
      const selected = await UserModel.findById(user._id)
        .select('+passwordHash')
        .lean<UserRecord>()
        .exec();

      expect(hidden?.passwordHash).toBeUndefined();
      expect(selected?.passwordHash).toBe('secret-hash');
    });

    it.each([0, -1, 100.5, Number.MAX_SAFE_INTEGER + 1])(
      'rejects invalid contribution amount %s',
      async (contributionAmount) => {
        await expect(CircleModel.create(newCircle({ contributionAmount }))).rejects.toMatchObject({
          name: 'ValidationError',
        });
      },
    );

    it('rejects invalid payment, turn, circle and payout numbers', async () => {
      await expect(PaymentModel.create(newPayment({ amount: 0 }))).rejects.toMatchObject({
        name: 'ValidationError',
      });
      await expect(PaymentModel.create(newPayment({ amount: 99.5 }))).rejects.toMatchObject({
        name: 'ValidationError',
      });
      await expect(PaymentModel.create(newPayment({ cycleNumber: 0 }))).rejects.toMatchObject({
        name: 'ValidationError',
      });
      await expect(TurnModel.create(newTurn({ turnOrder: 0 }))).rejects.toMatchObject({
        name: 'ValidationError',
      });
      await expect(
        CircleModel.create(newCircle({ reminderSettings: { enabled: true, daysBeforeDue: 31 } })),
      ).rejects.toMatchObject({ name: 'ValidationError' });
      await expect(PayoutModel.create(newPayout({ amount: -5 }))).rejects.toMatchObject({
        name: 'ValidationError',
      });
    });

    it('rejects a void reason longer than 500 characters', async () => {
      await expect(
        PaymentModel.create(
          newPayment({
            status: 'voided',
            voidedBy: new Types.ObjectId(),
            voidedAt: NOW,
            voidReason: 'x'.repeat(501),
          }),
        ),
      ).rejects.toMatchObject({ name: 'ValidationError' });
    });
  });
});
