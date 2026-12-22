import type { Turn } from '../../domain/entities/Turn';

export interface TurnDto {
  id: string;
  circleId: string;
  membershipId: string;
  turnOrder: number;
  createdAt: string;
}

export function toTurnDto(turn: Turn): TurnDto {
  return {
    id: turn.id,
    circleId: turn.circleId,
    membershipId: turn.membershipId,
    turnOrder: turn.turnOrder,
    createdAt: turn.createdAt.toISOString(),
  };
}
