import type { Circle } from '../../../domain/entities/Circle';
import { ConflictError, UnprocessableEntityError } from '../../../domain/errors/AppError';
import { OUTBOX_EVENT_TYPES, type CircleActivatedEventPayload } from '../../events';
import { toCircleDto, type CircleDto } from '../../dto/circleDto';
import type { Clock } from '../../ports/Clock';
import type { OutboxRepository } from '../../ports/OutboxRepository';
import type { UnitOfWork } from '../../ports/UnitOfWork';
import type { CircleRepository } from '../../ports/repositories/CircleRepository';
import type { MembershipRepository } from '../../ports/repositories/MembershipRepository';
import type { TurnRepository } from '../../ports/repositories/TurnRepository';
import { requireOrganizer } from '../shared/circleAccess';

export interface ActivateCircleInput {
  actorId: string;
  circleId: string;
}

export interface ActivateCircleOutput {
  circle: CircleDto;
}

export interface ActivateCircleDependencies {
  circles: CircleRepository;
  memberships: MembershipRepository;
  turns: TurnRepository;
  unitOfWork: UnitOfWork;
  outbox: OutboxRepository;
  clock: Clock;
}

export class ActivateCircleUseCase {
  constructor(private readonly deps: ActivateCircleDependencies) {}

  async execute(input: ActivateCircleInput): Promise<ActivateCircleOutput> {
    return this.deps.unitOfWork.runInTransaction(async () => {
      const { circle } = await requireOrganizer(this.deps, input.circleId, input.actorId);
      if (circle.status !== 'draft') {
        throw new ConflictError('Only draft circles can be activated');
      }

      const turns = await this.deps.turns.findByCircleId(input.circleId);
      if (turns.length === 0) {
        throw new UnprocessableEntityError('A circle needs at least one turn before activation');
      }

      const orders = turns.map((turn) => turn.turnOrder).sort((left, right) => left - right);
      const contiguous = orders.every((order, index) => order === index + 1);
      if (!contiguous) {
        throw new UnprocessableEntityError(
          'Turn orders must be contiguous from 1 to the number of turns',
        );
      }

      const activated: Circle = {
        ...circle,
        status: 'active',
        currentCycle: 1,
        updatedAt: this.deps.clock.now(),
      };
      await this.deps.circles.save(activated);
      const payload: CircleActivatedEventPayload = {
        circleId: activated.id,
        currentCycle: activated.currentCycle,
      };
      await this.deps.outbox.append({ type: OUTBOX_EVENT_TYPES.circleActivated, payload });

      return { circle: toCircleDto(activated) };
    });
  }
}
