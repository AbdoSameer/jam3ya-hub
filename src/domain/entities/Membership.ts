export type MembershipRole = 'organizer' | 'member';

export interface Membership {
  readonly id: string;
  readonly circleId: string;
  readonly userId: string;
  readonly role: MembershipRole;
  readonly createdAt: Date;
}
