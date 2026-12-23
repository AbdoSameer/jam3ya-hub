import { ForbiddenError } from '../../../domain/errors/AppError';
import type { PlatformRole } from '../../../domain/entities/User';
import type { DeadLetterEntry, DeadLetterHandler } from '../../ports/DeadLetterHandler';

export interface ListDeadLettersInput {
  actorId: string;
  actorRole: PlatformRole;
}

export interface ListDeadLettersOutput {
  deadLetters: DeadLetterEntry[];
}

export interface ListDeadLettersDependencies {
  deadLetters: DeadLetterHandler;
}

export class ListDeadLettersUseCase {
  constructor(private readonly deps: ListDeadLettersDependencies) {}

  async execute(input: ListDeadLettersInput): Promise<ListDeadLettersOutput> {
    if (input.actorRole !== 'admin') {
      throw new ForbiddenError('Only a platform admin can inspect the dead letter queue');
    }
    return { deadLetters: await this.deps.deadLetters.list() };
  }
}
