import { ConflictError } from '../../domain/errors/AppError';

interface MongoErrorLike {
  code?: unknown;
  codeName?: unknown;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as MongoErrorLike;
  return candidate.code === 11000 || candidate.codeName === 'DuplicateKey';
}

/**
 * Translates MongoDB duplicate-key errors into domain conflicts. Unique
 * indexes are the final guard when concurrent requests pass use case checks.
 */
export async function translateDuplicateKey<T>(
  operation: () => Promise<T>,
  message: string,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ConflictError(message, error);
    }
    throw error;
  }
}
