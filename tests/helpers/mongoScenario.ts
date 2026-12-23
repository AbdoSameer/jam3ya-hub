import { Types } from 'mongoose';

import { ActivateCircleUseCase } from '../../src/application/use-cases/circles/ActivateCircleUseCase';
import { CreateCircleUseCase } from '../../src/application/use-cases/circles/CreateCircleUseCase';
import { AddMemberUseCase } from '../../src/application/use-cases/memberships/AddMemberUseCase';
import { AssignTurnsUseCase } from '../../src/application/use-cases/turns/AssignTurnsUseCase';
import { UserModel } from '../../src/infrastructure/db/models';
import { MongoUnitOfWork } from '../../src/infrastructure/db/mongoUnitOfWork';
import { MongoCircleRepository } from '../../src/infrastructure/db/repositories/MongoCircleRepository';
import { MongoIdempotencyRepository } from '../../src/infrastructure/db/repositories/MongoIdempotencyRepository';
import { MongoMembershipRepository } from '../../src/infrastructure/db/repositories/MongoMembershipRepository';
import { MongoOutboxRepository } from '../../src/infrastructure/db/repositories/MongoOutboxRepository';
import { MongoPaymentRepository } from '../../src/infrastructure/db/repositories/MongoPaymentRepository';
import { MongoPayoutRepository } from '../../src/infrastructure/db/repositories/MongoPayoutRepository';
import { MongoRefreshTokenRepository } from '../../src/infrastructure/db/repositories/MongoRefreshTokenRepository';
import { MongoTurnRepository } from '../../src/infrastructure/db/repositories/MongoTurnRepository';
import { MongoUserRepository } from '../../src/infrastructure/db/repositories/MongoUserRepository';
import { ObjectIdGenerator } from '../../src/infrastructure/db/ObjectIdGenerator';
import { FixedClock } from './inMemoryRepositories';

export const MONGO_CONTRIBUTION_PIASTERS = 15000;
export const MONGO_START_DATE = new Date('2026-03-10T16:00:00.000Z');

export interface MongoUseCaseContext {
  unitOfWork: MongoUnitOfWork;
  users: MongoUserRepository;
  refreshTokens: MongoRefreshTokenRepository;
  circles: MongoCircleRepository;
  memberships: MongoMembershipRepository;
  turns: MongoTurnRepository;
  payments: MongoPaymentRepository;
  payouts: MongoPayoutRepository;
  outbox: MongoOutboxRepository;
  idempotency: MongoIdempotencyRepository;
  clock: FixedClock;
  ids: ObjectIdGenerator;
}

export function createMongoUseCaseContext(): MongoUseCaseContext {
  const unitOfWork = new MongoUnitOfWork();
  return {
    unitOfWork,
    users: new MongoUserRepository(),
    refreshTokens: new MongoRefreshTokenRepository(),
    circles: new MongoCircleRepository(),
    memberships: new MongoMembershipRepository(),
    turns: new MongoTurnRepository(unitOfWork),
    payments: new MongoPaymentRepository(),
    payouts: new MongoPayoutRepository(),
    outbox: new MongoOutboxRepository(),
    idempotency: new MongoIdempotencyRepository(),
    clock: new FixedClock(),
    ids: new ObjectIdGenerator(),
  };
}

export async function seedUser(id: string): Promise<void> {
  const createdAt = new Date('2025-12-01T00:00:00.000Z');
  await UserModel.create({
    _id: new Types.ObjectId(id),
    email: `${id}@jam3ya.test`,
    passwordHash: 'stored-hash',
    platformRole: 'user',
    createdAt,
    updatedAt: createdAt,
  });
}

export interface MongoCircleScenario extends MongoUseCaseContext {
  organizerId: string;
  memberAId: string;
  memberBId: string;
  circleId: string;
  organizerMembershipId: string;
  memberAMembershipId: string;
  memberBMembershipId: string;
  turnIds: string[];
}

export interface MongoScenarioOptions {
  activate?: boolean;
}

/**
 * Builds a persisted circle with three turns in payout order: member A,
 * member B, member A again (member A holds two shares).
 */
export async function createMongoCircleScenario(
  options: MongoScenarioOptions = {},
): Promise<MongoCircleScenario> {
  const context = createMongoUseCaseContext();
  const organizerId = context.ids.next();
  const memberAId = context.ids.next();
  const memberBId = context.ids.next();
  await seedUser(organizerId);
  await seedUser(memberAId);
  await seedUser(memberBId);

  const created = await new CreateCircleUseCase(context).execute({
    actorId: organizerId,
    name: 'Family circle',
    contributionAmount: MONGO_CONTRIBUTION_PIASTERS,
    frequency: 'monthly',
    startDate: MONGO_START_DATE,
  });
  const circleId = created.circle.id;

  const memberA = await new AddMemberUseCase(context).execute({
    actorId: organizerId,
    circleId,
    userId: memberAId,
  });
  const memberB = await new AddMemberUseCase(context).execute({
    actorId: organizerId,
    circleId,
    userId: memberBId,
  });
  const assigned = await new AssignTurnsUseCase(context).execute({
    actorId: organizerId,
    circleId,
    membershipIds: [memberA.membership.id, memberB.membership.id, memberA.membership.id],
  });

  if (options.activate !== false) {
    await new ActivateCircleUseCase(context).execute({ actorId: organizerId, circleId });
  }

  return {
    ...context,
    organizerId,
    memberAId,
    memberBId,
    circleId,
    organizerMembershipId: created.membership.id,
    memberAMembershipId: memberA.membership.id,
    memberBMembershipId: memberB.membership.id,
    turnIds: assigned.turns.map((turn) => turn.id),
  };
}
