import { ConflictError } from '../../../domain/errors/AppError';
import type { User } from '../../../domain/entities/User';
import type { UserDto } from '../../dto/userDto';
import type { Clock } from '../../ports/Clock';
import type { IdGenerator } from '../../ports/IdGenerator';
import type { PasswordHasher } from '../../ports/PasswordHasher';
import type { UserRepository } from '../../ports/repositories/UserRepository';
import { assertPassword, normalizeEmail } from './authInput';

export interface RegisterInput {
  email: string;
  password: string;
}

export interface RegisterOutput {
  user: UserDto;
}

export interface RegisterDependencies {
  users: UserRepository;
  passwordHasher: PasswordHasher;
  clock: Clock;
  ids: IdGenerator;
}

export class RegisterUseCase {
  constructor(private readonly deps: RegisterDependencies) {}

  async execute(input: RegisterInput): Promise<RegisterOutput> {
    const email = normalizeEmail(input.email);
    const password = assertPassword(input.password);

    const existing = await this.deps.users.findByEmail(email);
    if (existing) {
      throw new ConflictError('Email is already registered');
    }

    const now = this.deps.clock.now();
    const user: User = {
      id: this.deps.ids.next(),
      email,
      passwordHash: await this.deps.passwordHasher.hash(password),
      platformRole: 'user',
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.users.save(user);

    return {
      user: { id: user.id, email: user.email, platformRole: user.platformRole },
    };
  }
}
