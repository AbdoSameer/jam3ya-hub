import type { UserRepository } from '../../../application/ports/repositories/UserRepository';
import type { User } from '../../../domain/entities/User';
import { translateDuplicateKey } from '../mongoErrors';
import { UserModel, type UserRecord } from '../models';
import { cloneDate, parseObjectId } from './repositoryHelpers';

function toDomain(record: UserRecord): User {
  return {
    id: record._id.toHexString(),
    email: record.email,
    passwordHash: record.passwordHash,
    platformRole: record.platformRole,
    createdAt: cloneDate(record.createdAt),
    updatedAt: cloneDate(record.updatedAt),
  };
}

export class MongoUserRepository implements UserRepository {
  async findById(id: string): Promise<User | null> {
    const objectId = parseObjectId(id);
    if (!objectId) {
      return null;
    }

    const record = await UserModel.findOne({ _id: objectId })
      .select('+passwordHash')
      .lean<UserRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const record = await UserModel.findOne({ email })
      .select('+passwordHash')
      .lean<UserRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async save(user: User): Promise<void> {
    const objectId = parseObjectId(user.id);
    if (!objectId) {
      throw new Error('User id must be a 24-character hex ObjectId');
    }

    await translateDuplicateKey(
      () =>
        UserModel.findOneAndUpdate(
          { _id: objectId },
          {
            $set: {
              email: user.email,
              passwordHash: user.passwordHash,
              platformRole: user.platformRole,
              createdAt: user.createdAt,
              updatedAt: user.updatedAt,
            },
          },
          { upsert: true, runValidators: true, returnDocument: 'after' },
        ).exec(),
      'Email is already registered',
    );
  }
}
