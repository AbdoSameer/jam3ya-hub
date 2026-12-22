import { CircleModel } from './CircleModel';
import { IdempotencyRecordModel } from './IdempotencyRecordModel';
import { MembershipModel } from './MembershipModel';
import { OutboxEventModel } from './OutboxEventModel';
import { PaymentModel } from './PaymentModel';
import { PayoutModel } from './PayoutModel';
import { RefreshTokenModel } from './RefreshTokenModel';
import { TurnModel } from './TurnModel';
import { UserModel } from './UserModel';

export { CircleModel, type CircleRecord } from './CircleModel';
export { IdempotencyRecordModel, type IdempotencyRecordData } from './IdempotencyRecordModel';
export { MembershipModel, type MembershipRecord } from './MembershipModel';
export { OutboxEventModel, type OutboxEventRecord } from './OutboxEventModel';
export { PaymentModel, type PaymentRecord } from './PaymentModel';
export { PayoutModel, type PayoutRecord } from './PayoutModel';
export { RefreshTokenModel, type RefreshTokenRecord } from './RefreshTokenModel';
export { TurnModel, type TurnRecord } from './TurnModel';
export { UserModel, type UserRecord } from './UserModel';

export async function syncAllIndexes(): Promise<void> {
  await UserModel.syncIndexes();
  await RefreshTokenModel.syncIndexes();
  await CircleModel.syncIndexes();
  await MembershipModel.syncIndexes();
  await TurnModel.syncIndexes();
  await PaymentModel.syncIndexes();
  await PayoutModel.syncIndexes();
  await OutboxEventModel.syncIndexes();
  await IdempotencyRecordModel.syncIndexes();
}
