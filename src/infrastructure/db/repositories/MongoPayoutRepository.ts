import type { PayoutRepository } from '../../../application/ports/repositories/PayoutRepository';
import type { Payout } from '../../../domain/entities/Payout';
import { translateDuplicateKey } from '../mongoErrors';
import { PayoutModel, type PayoutRecord } from '../models';
import { storedPiastersToMoney } from '../models/schemaHelpers';
import { cloneDate, parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: PayoutRecord): Payout {
  return {
    id: record._id.toHexString(),
    circleId: record.circleId.toHexString(),
    cycleNumber: record.cycleNumber,
    recipientTurnId: record.recipientTurnId.toHexString(),
    amount: storedPiastersToMoney(record.amount),
    recordedBy: record.recordedBy.toHexString(),
    recordedAt: cloneDate(record.recordedAt),
  };
}

export class MongoPayoutRepository implements PayoutRepository {
  async findByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payout | null> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return null;
    }

    const record = await PayoutModel.findOne({
      circleId: circleObjectId,
      cycleNumber,
    })
      .lean<PayoutRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findByCircleId(circleId: string): Promise<Payout[]> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return [];
    }

    const records = await PayoutModel.find({ circleId: circleObjectId })
      .sort({ cycleNumber: 1 })
      .lean<PayoutRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async save(payout: Payout): Promise<void> {
    const _id = requireObjectId(payout.id, 'payout id');
    const circleId = requireObjectId(payout.circleId, 'circleId');
    const recipientTurnId = requireObjectId(payout.recipientTurnId, 'recipientTurnId');
    const recordedBy = requireObjectId(payout.recordedBy, 'recordedBy');

    await translateDuplicateKey(
      () =>
        PayoutModel.findOneAndUpdate(
          { _id },
          {
            $set: {
              circleId,
              cycleNumber: payout.cycleNumber,
              recipientTurnId,
              amount: payout.amount.piasters,
              recordedBy,
              recordedAt: payout.recordedAt,
            },
          },
          { upsert: true, runValidators: true, returnDocument: 'after' },
        ).exec(),
      'A payout has already been recorded for this cycle',
    );
  }
}
