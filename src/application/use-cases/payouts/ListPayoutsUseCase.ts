import { toPayoutDto, type PayoutDto } from '../../dto/payoutDto';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { PayoutRepository } from '../../ports/repositories/PayoutRepository';
import { requireMember } from '../shared/circleAccess';

export interface ListPayoutsInput {
  actorId: string;
  circleId: string;
}

export interface ListPayoutsOutput {
  payouts: PayoutDto[];
}

export interface ListPayoutsDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  payouts: PayoutRepository;
}

export class ListPayoutsUseCase {
  constructor(private readonly deps: ListPayoutsDependencies) {}

  async execute(input: ListPayoutsInput): Promise<ListPayoutsOutput> {
    await requireMember(this.deps, input.circleId, input.actorId);
    const payouts = await this.deps.payouts.findByCircleId(input.circleId);
    payouts.sort((left, right) => left.cycleNumber - right.cycleNumber);
    return { payouts: payouts.map(toPayoutDto) };
  }
}
