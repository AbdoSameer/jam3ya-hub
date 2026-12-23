import type { CircleRepository } from '../../../application/ports/repositories/CircleRepository';
import type { Circle } from '../../../domain/entities/Circle';
import { CircleModel, type CircleRecord } from '../models';
import { storedPiastersToMoney } from '../models/schemaHelpers';
import { cloneDate, parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: CircleRecord): Circle {
  return {
    id: record._id.toHexString(),
    name: record.name,
    contributionAmount: storedPiastersToMoney(record.contributionAmount),
    frequency: record.frequency,
    startDate: cloneDate(record.startDate),
    status: record.status,
    currentCycle: record.currentCycle,
    reminderSettings: {
      enabled: record.reminderSettings.enabled,
      daysBeforeDue: record.reminderSettings.daysBeforeDue,
    },
    createdAt: cloneDate(record.createdAt),
    updatedAt: cloneDate(record.updatedAt),
  };
}

export class MongoCircleRepository implements CircleRepository {
  async findById(id: string): Promise<Circle | null> {
    const objectId = parseObjectId(id);
    if (!objectId) {
      return null;
    }

    const record = await CircleModel.findOne({ _id: objectId }).lean<CircleRecord>().exec();
    return record ? toDomain(record) : null;
  }

  async findActiveWithRemindersEnabled(): Promise<Circle[]> {
    const records = await CircleModel.find({
      status: 'active',
      'reminderSettings.enabled': true,
    })
      .sort({ _id: 1 })
      .lean<CircleRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async save(circle: Circle): Promise<void> {
    const _id = requireObjectId(circle.id, 'circle id');
    await CircleModel.findOneAndUpdate(
      { _id },
      {
        $set: {
          name: circle.name,
          contributionAmount: circle.contributionAmount.piasters,
          frequency: circle.frequency,
          startDate: circle.startDate,
          status: circle.status,
          currentCycle: circle.currentCycle,
          reminderSettings: {
            enabled: circle.reminderSettings.enabled,
            daysBeforeDue: circle.reminderSettings.daysBeforeDue,
          },
          createdAt: circle.createdAt,
          updatedAt: circle.updatedAt,
        },
      },
      { upsert: true, runValidators: true, returnDocument: 'after' },
    ).exec();
  }
}
