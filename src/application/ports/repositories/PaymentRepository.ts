import type { Payment } from '../../../domain/entities/Payment';

export interface PaymentRepository {
  findByIdForCircle(paymentId: string, circleId: string): Promise<Payment | null>;
  findConfirmed(
    circleId: string,
    payerTurnId: string,
    cycleNumber: number,
  ): Promise<Payment | null>;
  findConfirmedByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payment[]>;
  findByCircleId(circleId: string): Promise<Payment[]>;
  save(payment: Payment): Promise<void>;
}
