import type { Circle, CircleFrequency, ReminderSettings } from '../../../domain/entities/Circle';
import type { Membership } from '../../../domain/entities/Membership';
import { Money } from '../../../domain/value-objects/Money';
import { toCircleDto, type CircleDto } from '../../dto/circleDto';
import { toMembershipDto, type MembershipDto } from '../../dto/membershipDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import {
  assertCircleFrequency,
  assertStartDate,
  normalizeCircleName,
  normalizeReminderSettings,
} from '../shared/circleInput';

export interface CreateCircleInput {
  actorId: string;
  name: string;
  contributionAmount: number;
  frequency: CircleFrequency;
  startDate: Date;
  reminderSettings?: ReminderSettings;
}

export interface CreateCircleOutput {
  circle: CircleDto;
  membership: MembershipDto;
}

export interface CreateCircleDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  unitOfWork: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
}

const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { enabled: false, daysBeforeDue: 0 };

export class CreateCircleUseCase {
  constructor(private readonly deps: CreateCircleDependencies) {}

  async execute(input: CreateCircleInput): Promise<CreateCircleOutput> {
    const name = normalizeCircleName(input.name);
    const contributionAmount = Money.fromPiasters(input.contributionAmount);
    const frequency = assertCircleFrequency(input.frequency);
    const startDate = assertStartDate(input.startDate);
    const reminderSettings = normalizeReminderSettings(
      input.reminderSettings ?? DEFAULT_REMINDER_SETTINGS,
    );
    const now = this.deps.clock.now();
    const circle: Circle = {
      id: this.deps.ids.next(),
      name,
      contributionAmount,
      frequency,
      startDate,
      status: 'draft',
      currentCycle: 0,
      reminderSettings,
      createdAt: now,
      updatedAt: now,
    };
    const membership: Membership = {
      id: this.deps.ids.next(),
      circleId: circle.id,
      userId: input.actorId,
      role: 'organizer',
      createdAt: now,
    };

    await this.deps.unitOfWork.runInTransaction(async () => {
      await this.deps.circles.save(circle);
      await this.deps.memberships.save(membership);
    });

    return { circle: toCircleDto(circle), membership: toMembershipDto(membership) };
  }
}
