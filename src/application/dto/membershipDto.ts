import type { Membership, MembershipRole } from '../../domain/entities/Membership';

export interface MembershipDto {
  id: string;
  circleId: string;
  userId: string;
  role: MembershipRole;
  createdAt: string;
}

export function toMembershipDto(membership: Membership): MembershipDto {
  return {
    id: membership.id,
    circleId: membership.circleId,
    userId: membership.userId,
    role: membership.role,
    createdAt: membership.createdAt.toISOString(),
  };
}
