import type { PlatformRole } from '../../domain/entities/User';

export interface UserDto {
  id: string;
  email: string;
  platformRole: PlatformRole;
}
