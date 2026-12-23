import type { Payout } from '../../../domain/entities/Payout';

export interface PayoutRepository {
  findByCircleAndCycle(circleId: string, cycleNumber: number): Promise<Payout | null>;
  findByCircleId(circleId: string): Promise<Payout[]>;
  save(payout: Payout): Promise<void>;
}
