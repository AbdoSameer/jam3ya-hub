import type { Turn } from '../../../domain/entities/Turn';

export interface TurnRepository {
  findByIdForCircle(turnId: string, circleId: string): Promise<Turn | null>;
  findByCircleId(circleId: string): Promise<Turn[]>;
  replaceForCircle(circleId: string, turns: Turn[]): Promise<void>;
}
