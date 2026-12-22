export interface Turn {
  readonly id: string;
  readonly circleId: string;
  readonly membershipId: string;
  readonly turnOrder: number;
  readonly createdAt: Date;
}
