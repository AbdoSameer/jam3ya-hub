export type PlatformRole = 'user' | 'admin';

export interface User {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly platformRole: PlatformRole;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
