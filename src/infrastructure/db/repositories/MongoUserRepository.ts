import type { UserRepository } from '../../../application/ports/repositories/UserRepository';
import type { User } from '../../../domain/entities/User';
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
}
