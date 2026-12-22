import { InternalServerError } from '../../../domain/errors/AppError';
import { Money } from '../../../domain/value-objects/Money';

export function isValidPiasters(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export const PIASTERS_VALIDATION_MESSAGE = 'must be a positive safe integer in piasters';

export function isIntegerBetween(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

/**
 * Turns a persisted piasters field back into Money. Invalid stored data is a
 * server fault, not a client validation error.
 */
export function storedPiastersToMoney(value: number): Money {
  try {
    return Money.fromPiasters(value);
  } catch (error) {
    throw new InternalServerError('Stored monetary amount is invalid', error);
  }
}
