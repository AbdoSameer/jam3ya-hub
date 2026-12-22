import type { TurnRepository } from '../../../application/ports/repositories/TurnRepository';
import type { UnitOfWork } from '../../../application/ports/UnitOfWork';
import type { Turn } from '../../../domain/entities/Turn';
import { BadRequestError } from '../../../domain/errors/AppError';
import { translateDuplicateKey } from '../mongoErrors';
import { TurnModel, type TurnRecord } from '../models';
import { cloneDate, parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: TurnRecord): Turn {
  return {
    id: record._id.toHexString(),
    circleId: record.circleId.toHexString(),
    membershipId: record.membershipId.toHexString(),
    turnOrder: record.turnOrder,
    createdAt: cloneDate(record.createdAt),
  };
}

export class MongoTurnRepository implements TurnRepository {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async findByIdForCircle(turnId: string, circleId: string): Promise<Turn | null> {
    const turnObjectId = parseObjectId(turnId);
    const circleObjectId = parseObjectId(circleId);
    if (!turnObjectId || !circleObjectId) {
      return null;
    }

    const record = await TurnModel.findOne({ _id: turnObjectId, circleId: circleObjectId })
      .lean<TurnRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findByCircleId(circleId: string): Promise<Turn[]> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return [];
    }

    const records = await TurnModel.find({ circleId: circleObjectId })
      .sort({ turnOrder: 1 })
      .lean<TurnRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async replaceForCircle(circleId: string, turns: Turn[]): Promise<void> {
    const circleObjectId = requireObjectId(circleId, 'circleId');
    const records = turns.map((turn) => {
      if (turn.circleId !== circleId) {
        throw new BadRequestError('Every turn must belong to the circle being replaced');
      }
      return {
        _id: requireObjectId(turn.id, 'turn id'),
        circleId: circleObjectId,
        membershipId: requireObjectId(turn.membershipId, 'membershipId'),
        turnOrder: turn.turnOrder,
        createdAt: turn.createdAt,
      };
    });

    await translateDuplicateKey(
      () =>
        this.unitOfWork.runInTransaction(async () => {
          await TurnModel.deleteMany({ circleId: circleObjectId }).exec();
          if (records.length > 0) {
            await TurnModel.insertMany(records);
          }
        }),
      'A turn with this order already exists in the circle',
    );
  }
}
