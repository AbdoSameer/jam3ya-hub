import type { Payout } from '../../../domain/entities/Payout';

export interface PayoutRepository {
  findByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payout | null>;
  save(payout: Payout): Promise<void>;
}
