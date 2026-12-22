import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Circle } from '../../../src/domain/entities/Circle';
import type { Membership } from '../../../src/domain/entities/Membership';
import { Money } from '../../../src/domain/value-objects/Money';
import { CircleModel, MembershipModel } from '../../../src/infrastructure/db/models';
import { MongoUnitOfWork } from '../../../src/infrastructure/db/mongoUnitOfWork';
import { MongoCircleRepository } from '../../../src/infrastructure/db/repositories/MongoCircleRepository';
import { MongoMembershipRepository } from '../../../src/infrastructure/db/repositories/MongoMembershipRepository';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

const NOW = new Date('2026-01-01T10:00:00.000Z');

function makeCircle(id = new Types.ObjectId().toHexString()): Circle {
  return {
    id,
    name: `Circle ${id}`,
    contributionAmount: Money.fromPiasters(15000),
    frequency: 'monthly',
    startDate: new Date('2026-03-10T16:00:00.000Z'),
    status: 'draft',
    currentCycle: 0,
    reminderSettings: { enabled: false, daysBeforeDue: 0 },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeMembership(circleId: string): Membership {
  return {
    id: new Types.ObjectId().toHexString(),
    circleId,
    userId: new Types.ObjectId().toHexString(),
    role: 'member',
    createdAt: NOW,
  };
}

describe('MongoUnitOfWork', () => {
  let mongo: MongoTestDb;
  let unitOfWork: MongoUnitOfWork;
  let circles: MongoCircleRepository;
  let memberships: MongoMembershipRepository;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
    unitOfWork = new MongoUnitOfWork();
    circles = new MongoCircleRepository();
    memberships = new MongoMembershipRepository();
  });

  beforeEach(async () => {
    await mongo.clear();
  });

  afterAll(async () => {
    await mongo.stop();
  });

  it('commits writes from multiple repositories and returns the callback result', async () => {
    const circle = makeCircle();
    const membership = makeMembership(circle.id);

    const result = await unitOfWork.runInTransaction(async () => {
      await circles.save(circle);
      await memberships.save(membership);
      return 'committed';
    });

    expect(result).toBe('committed');
    expect(await circles.findById(circle.id)).toEqual(circle);
    expect(await memberships.findByIdForCircle(membership.id, circle.id)).toEqual(membership);
  });

  it('rolls back every write when the callback throws', async () => {
    const circle = makeCircle();
    const membership = makeMembership(circle.id);

    await expect(
      unitOfWork.runInTransaction(async () => {
        await circles.save(circle);
        await memberships.save(membership);
        throw new Error('abort transaction');
      }),
    ).rejects.toThrow('abort transaction');

    expect(await CircleModel.countDocuments()).toBe(0);
    expect(await MembershipModel.countDocuments()).toBe(0);
  });

  it('joins nested transaction calls to the active transaction', async () => {
    const circle = makeCircle();
    const membership = makeMembership(circle.id);

    const result = await unitOfWork.runInTransaction(async () => {
      await circles.save(circle);
      return unitOfWork.runInTransaction(async () => {
        await memberships.save(membership);
        return 'nested';
      });
    });

    expect(result).toBe('nested');
    expect(await CircleModel.countDocuments()).toBe(1);
    expect(await MembershipModel.countDocuments()).toBe(1);
  });

  it('rolls back work from nested calls when the outer transaction fails', async () => {
    const circle = makeCircle();
    const membership = makeMembership(circle.id);

    await expect(
      unitOfWork.runInTransaction(async () => {
        await unitOfWork.runInTransaction(async () => {
          await circles.save(circle);
        });
        await memberships.save(membership);
        throw new Error('outer failure');
      }),
    ).rejects.toThrow('outer failure');

    expect(await CircleModel.countDocuments()).toBe(0);
    expect(await MembershipModel.countDocuments()).toBe(0);
  });

  it('keeps writes started outside a transaction out of its rollback', async () => {
    const rolledBack = makeCircle();
    const kept = makeCircle();
    const keptWrite = circles.save(kept);

    await expect(
      unitOfWork.runInTransaction(async () => {
        await circles.save(rolledBack);
        await keptWrite;
        throw new Error('rollback only the transaction');
      }),
    ).rejects.toThrow('rollback only the transaction');

    expect(await circles.findById(kept.id)).toEqual(kept);
    expect(await circles.findById(rolledBack.id)).toBeNull();
  });

  it('retries the callback after a write conflict so read-modify-write loses no update', async () => {
    const circle = makeCircle();
    await circles.save(circle);

    let callsAtBarrier = 0;
    let releaseBarrier: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const incrementCycle = async (): Promise<number> => {
      let attempt = 0;
      return unitOfWork.runInTransaction(async () => {
        attempt += 1;
        const current = await circles.findById(circle.id);
        if (!current) {
          throw new Error('Circle missing inside transaction');
        }
        if (attempt === 1) {
          callsAtBarrier += 1;
          if (callsAtBarrier === 2) {
            releaseBarrier();
          }
          await barrier;
        }
        await circles.save({
          ...current,
          currentCycle: current.currentCycle + 1,
          updatedAt: new Date(current.updatedAt.getTime() + attempt),
        });
        return attempt;
      });
    };

    const results = await Promise.all([incrementCycle(), incrementCycle()]);

    expect([...results].sort()).toEqual([1, 2]);
    expect((await circles.findById(circle.id))?.currentCycle).toBe(2);
  });
});
