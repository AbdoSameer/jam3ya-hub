import type { Membership } from '../../../domain/entities/Membership';

export interface MembershipRepository {
  findByCircleAndUser(circleId: string, userId: string): Promise<Membership | null>;
  findByCircleId(circleId: string): Promise<Membership[]>;
  findByIdForCircle(membershipId: string, circleId: string): Promise<Membership | null>;
  save(membership: Membership): Promise<void>;
}
