import type { Circle } from '../../../domain/entities/Circle';

export interface CircleRepository {
  findById(id: string): Promise<Circle | null>;
  save(circle: Circle): Promise<void>;
}
