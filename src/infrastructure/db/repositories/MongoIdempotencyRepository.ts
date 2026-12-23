import type {
  SaveIdempotencyRecordInput,
  IdempotencyRepository,
} from '../../../application/ports/IdempotencyRepository';
import type { IdempotencyRecord } from '../../../domain/entities/IdempotencyRecord';
import { translateDuplicateKey } from '../mongoErrors';
import { IdempotencyRecordModel, type IdempotencyRecordData } from '../models';
import { parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: IdempotencyRecordData): IdempotencyRecord {
  return {
    userId: record.userId.toHexString(),
    route: record.route,
    key: record.key,
    requestHash: record.requestHash,
    response: record.response,
    expiresAt: new Date(record.expiresAt.getTime()),
  };
}

export class MongoIdempotencyRepository implements IdempotencyRepository {
  async find(
    userId: string,
    route: string,
    key: string,
    now: Date,
  ): Promise<IdempotencyRecord | null> {
    const userObjectId = parseObjectId(userId);
    if (!userObjectId) {
      return null;
    }

    const record = await IdempotencyRecordModel.findOne({
      userId: userObjectId,
      route,
      key,
      expiresAt: { $gt: now },
    })
      .lean<IdempotencyRecordData>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async save(input: SaveIdempotencyRecordInput): Promise<void> {
    const userId = requireObjectId(input.userId, 'userId');
    await translateDuplicateKey(
      () =>
        IdempotencyRecordModel.findOneAndUpdate(
          { userId, route: input.route, key: input.key },
          {
            $set: {
              requestHash: input.requestHash,
              response: input.response,
              expiresAt: input.expiresAt,
            },
          },
          { upsert: true, runValidators: true, returnDocument: 'after' },
        ).exec(),
      'Idempotency key is already in use',
    );
  }
}
