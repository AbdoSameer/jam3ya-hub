import type { Circle } from '../../../domain/entities/Circle';

export interface CircleRepository {
  findById(id: string): Promise<Circle | null>;
  findActiveWithRemindersEnabled(): Promise<Circle[]>;
  save(circle: Circle): Promise<void>;
}
