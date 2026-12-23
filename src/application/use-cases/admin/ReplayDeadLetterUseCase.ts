import { ForbiddenError } from '../../../domain/errors/AppError';
import type { PlatformRole } from '../../../domain/entities/User';
import type { DeadLetterHandler, DeadLetterReplayResult } from '../../ports/DeadLetterHandler';

export interface ReplayDeadLetterInput {
  actorId: string;
  actorRole: PlatformRole;
  dlqJobId: string;
}

export interface ReplayDeadLetterDependencies {
  deadLetters: DeadLetterHandler;
}

export class ReplayDeadLetterUseCase {
  constructor(private readonly deps: ReplayDeadLetterDependencies) {}

  async execute(input: ReplayDeadLetterInput): Promise<DeadLetterReplayResult> {
    if (input.actorRole !== 'admin') {
      throw new ForbiddenError('Only a platform admin can replay dead letter jobs');
    }
    return this.deps.deadLetters.replay(input.dlqJobId, input.actorId);
  }
}
