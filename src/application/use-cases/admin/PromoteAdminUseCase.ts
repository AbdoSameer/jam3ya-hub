import { NotFoundError } from '../../../domain/errors/AppError';
import type { UserDto } from '../../dto/userDto';
import type { Clock } from '../../ports/Clock';
import type { UserRepository } from '../../ports/repositories/UserRepository';
import { normalizeEmail } from '../auth/authInput';

export interface PromoteAdminInput {
  email: string;
}

export interface PromoteAdminOutput {
  user: UserDto;
  changed: boolean;
}

export interface PromoteAdminDependencies {
  users: UserRepository;
  clock: Clock;
}

/**
 * Operator-only use case backing the CLI promotion script. This is deliberately
 * not wired into any HTTP route, so platform roles cannot be escalated through
 * the public API.
 */
export class PromoteAdminUseCase {
  constructor(private readonly deps: PromoteAdminDependencies) {}

  async execute(input: PromoteAdminInput): Promise<PromoteAdminOutput> {
    const email = normalizeEmail(input.email);
    const user = await this.deps.users.findByEmail(email);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    if (user.platformRole === 'admin') {
      return {
        user: { id: user.id, email: user.email, platformRole: user.platformRole },
        changed: false,
      };
    }

    await this.deps.users.save({
      ...user,
      platformRole: 'admin',
      updatedAt: this.deps.clock.now(),
    });

    return {
      user: { id: user.id, email: user.email, platformRole: 'admin' },
      changed: true,
    };
  }
}
