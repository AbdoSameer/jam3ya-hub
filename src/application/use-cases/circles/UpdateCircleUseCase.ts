import type { Circle, CircleFrequency, ReminderSettings } from '../../../domain/entities/Circle';
import { BadRequestError, ConflictError } from '../../../domain/errors/AppError';
import { Money } from '../../../domain/value-objects/Money';
import { toCircleDto, type CircleDto } from '../../dto/circleDto';
import type { Clock } from '../../ports/Clock';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import { requireOrganizer } from '../shared/circleAccess';
import {
  assertCircleFrequency,
  assertStartDate,
  normalizeCircleName,
  normalizeReminderSettings,
} from '../shared/circleInput';

export interface UpdateCircleInput {
  actorId: string;
  circleId: string;
  name?: string;
  contributionAmount?: number;
  frequency?: CircleFrequency;
  startDate?: Date;
  reminderSettings?: ReminderSettings;
}

export interface UpdateCircleOutput {
  circle: CircleDto;
}

export interface UpdateCircleDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  clock: Clock;
}

export class UpdateCircleUseCase {
  constructor(private readonly deps: UpdateCircleDependencies) {}

  async execute(input: UpdateCircleInput): Promise<UpdateCircleOutput> {
    const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
    if (circle.status !== 'draft') {
      throw new ConflictError('Circle can only be edited while it is in draft');
    }
    if (
      input.name === undefined &&
      input.contributionAmount === undefined &&
      input.frequency === undefined &&
      input.startDate === undefined &&
      input.reminderSettings === undefined
    ) {
      throw new BadRequestError('At least one circle field must be provided');
    }

    const updated: Circle = {
      ...circle,
      name: input.name !== undefined ? normalizeCircleName(input.name) : circle.name,
      contributionAmount:
        input.contributionAmount !== undefined
          ? Money.fromPiasters(input.contributionAmount)
          : circle.contributionAmount,
      frequency:
        input.frequency !== undefined ? assertCircleFrequency(input.frequency) : circle.frequency,
      startDate:
        input.startDate !== undefined ? assertStartDate(input.startDate) : circle.startDate,
      reminderSettings:
        input.reminderSettings !== undefined
          ? normalizeReminderSettings(input.reminderSettings)
          : circle.reminderSettings,
      updatedAt: this.deps.clock.now(),
    };

    await this.deps.circles.save(updated);

    return { circle: toCircleDto(updated) };
  }
}
