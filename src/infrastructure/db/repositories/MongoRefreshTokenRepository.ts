import type {
  CreateRefreshTokenInput,
  RefreshTokenRepository,
} from '../../../application/ports/repositories/RefreshTokenRepository';
import type { RefreshToken } from '../../../domain/entities/RefreshToken';
import { translateDuplicateKey } from '../mongoErrors';
import { RefreshTokenModel, type RefreshTokenRecord } from '../models';
import { requireObjectId } from './repositoryHelpers';

function toDomain(record: RefreshTokenRecord): RefreshToken {
  return {
    userId: record.userId.toHexString(),
    tokenHash: record.tokenHash,
    expiresAt: new Date(record.expiresAt.getTime()),
    revokedAt: record.revokedAt ? new Date(record.revokedAt.getTime()) : null,
  };
}

export class MongoRefreshTokenRepository implements RefreshTokenRepository {
  async create(input: CreateRefreshTokenInput): Promise<void> {
    await translateDuplicateKey(
      () =>
        RefreshTokenModel.create({
          userId: requireObjectId(input.userId, 'userId'),
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          revokedAt: null,
        }),
      'Refresh token already exists',
    );
  }

  async rotate(tokenHash: string, now: Date): Promise<RefreshToken | null> {
    const record = await RefreshTokenModel.findOneAndUpdate(
      { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { revokedAt: now } },
      { returnDocument: 'before' },
    )
      .lean<RefreshTokenRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async revoke(tokenHash: string, now: Date): Promise<void> {
    await RefreshTokenModel.updateOne(
      { tokenHash, revokedAt: null },
      { $set: { revokedAt: now } },
    ).exec();
  }
}
