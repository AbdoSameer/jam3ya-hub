import type { PaymentRepository } from '../../../application/ports/repositories/PaymentRepository';
import type { Payment } from '../../../domain/entities/Payment';
import { translateDuplicateKey } from '../mongoErrors';
import { PaymentModel, type PaymentRecord } from '../models';
import { storedPiastersToMoney } from '../models/schemaHelpers';
import { cloneDate, cloneNullableDate, parseObjectId, requireObjectId } from './repositoryHelpers';

function toDomain(record: PaymentRecord): Payment {
  return {
    id: record._id.toHexString(),
    circleId: record.circleId.toHexString(),
    payerTurnId: record.payerTurnId.toHexString(),
    cycleNumber: record.cycleNumber,
    amount: storedPiastersToMoney(record.amount),
    status: record.status,
    recordedBy: record.recordedBy.toHexString(),
    recordedAt: cloneDate(record.recordedAt),
    voidedBy: record.voidedBy ? record.voidedBy.toHexString() : null,
    voidedAt: cloneNullableDate(record.voidedAt),
    voidReason: record.voidReason ?? null,
  };
}

export class MongoPaymentRepository implements PaymentRepository {
  async findByIdForCircle(paymentId: string, circleId: string): Promise<Payment | null> {
    const paymentObjectId = parseObjectId(paymentId);
    const circleObjectId = parseObjectId(circleId);
    if (!paymentObjectId || !circleObjectId) {
      return null;
    }

    const record = await PaymentModel.findOne({
      _id: paymentObjectId,
      circleId: circleObjectId,
    })
      .lean<PaymentRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findConfirmed(
    circleId: string,
    payerTurnId: string,
    cycleNumber: number,
  ): Promise<Payment | null> {
    const circleObjectId = parseObjectId(circleId);
    const turnObjectId = parseObjectId(payerTurnId);
    if (!circleObjectId || !turnObjectId) {
      return null;
    }

    const record = await PaymentModel.findOne({
      circleId: circleObjectId,
      payerTurnId: turnObjectId,
      cycleNumber,
      status: 'confirmed',
    })
      .lean<PaymentRecord>()
      .exec();
    return record ? toDomain(record) : null;
  }

  async findConfirmedByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payment[]> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return [];
    }

    const records = await PaymentModel.find({
      circleId: circleObjectId,
      cycleNumber,
      status: 'confirmed',
    })
      .lean<PaymentRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async findByCircleId(circleId: string): Promise<Payment[]> {
    const circleObjectId = parseObjectId(circleId);
    if (!circleObjectId) {
      return [];
    }

    const records = await PaymentModel.find({ circleId: circleObjectId })
      .sort({ cycleNumber: 1, recordedAt: 1 })
      .lean<PaymentRecord[]>()
      .exec();
    return records.map(toDomain);
  }

  async save(payment: Payment): Promise<void> {
    const _id = requireObjectId(payment.id, 'payment id');
    const circleId = requireObjectId(payment.circleId, 'circleId');
    const payerTurnId = requireObjectId(payment.payerTurnId, 'payerTurnId');
    const recordedBy = requireObjectId(payment.recordedBy, 'recordedBy');
    const voidedBy =
      payment.voidedBy === null ? null : requireObjectId(payment.voidedBy, 'voidedBy');

    await translateDuplicateKey(
      () =>
        PaymentModel.findOneAndUpdate(
          { _id },
          {
            $set: {
              circleId,
              payerTurnId,
              cycleNumber: payment.cycleNumber,
              amount: payment.amount.piasters,
              status: payment.status,
              recordedBy,
              recordedAt: payment.recordedAt,
              voidedBy,
              voidedAt: payment.voidedAt,
              voidReason: payment.voidReason,
            },
          },
          { upsert: true, runValidators: true, returnDocument: 'after' },
        ).exec(),
      'A confirmed payment already exists for this turn and cycle',
    );
  }
}
