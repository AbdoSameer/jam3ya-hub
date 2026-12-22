import type { MembershipRepository } from '../../../application/ports/repositories/MembershipRepository';
import type { Membership } from '../../../domain/entities/Membership';
import { translateDuplicateKey } from '../mongoErrors';
import { MembershipModel, type MembershipRecord } from '../models';
import { cloneDate, parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: MembershipRecord): Membership {
  return {
    id: record._id.toHexString(),
    circleId: record.circleId.toHexString(),
    userId: record.userId.toHexString(),
    role: record.role,
    createdAt: cloneDate(record.createdAt),
  };
}

export class MongoMembershipRepository implements MembershipRepository {
  async findByCircleAndUser(circleId: string, userId: string): Promise<Membership | null> {
    const circleObjectId = parseObjectId(circleId);
    const userObjectId = parseObjectId(userId);
    if (!circleObjectId || !userObjectId) {
      return null;
    }

    const record = await MembershipModel.findOne({
      circleId: circleObjectId,
      userId: userObjectId,
    })
      .lean<MembershipRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findByCircleId(circleId: string): Promise<Membership[]> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return [];
    }

    const records = await MembershipModel.find({ circleId: circleObjectId })
      .lean<MembershipRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async findByIdForCircle(membershipId: string, circleId: string): Promise<Membership | null> {
    const membershipObjectId = parseObjectId(membershipId);
    const circleObjectId = parseObjectId(circleId);
    if (!membershipObjectId || !circleObjectId) {
      return null;
    }

    const record = await MembershipModel.findOne({
      _id: membershipObjectId,
      circleId: circleObjectId,
    })
      .lean<MembershipRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async save(membership: Membership): Promise<void> {
    const _id = requireObjectId(membership.id, 'membership id');
    const circleId = requireObjectId(membership.circleId, 'circleId');
    const userId = requireObjectId(membership.userId, 'userId');

    await translateDuplicateKey(
      () =>
        MembershipModel.findOneAndUpdate(
          { _id },
          {
            $set: {
              circleId,
              userId,
              role: membership.role,
              createdAt: membership.createdAt,
            },
          },
          { upsert: true, runValidators: true, returnDocument: 'after' },
        ).exec(),
      'User is already a member of this circle',
    );
  }
}
