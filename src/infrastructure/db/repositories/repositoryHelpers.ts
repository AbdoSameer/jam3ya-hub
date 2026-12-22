import { Types } from 'mongoose';

import { BadRequestError } from '../../../domain/errors/AppError';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export function parseObjectId(value: string): Types.ObjectId | null {
  if (!OBJECT_ID_PATTERN.test(value)) {
    return null;
  }
  return new Types.ObjectId(value);
}

export function requireObjectId(value: string, field: string): Types.ObjectId {
  const objectId = parseObjectId(value);
  if (!objectId) {
    throw new BadRequestError(`${field} must be a valid identifier`);
  }
  return objectId;
}

export function cloneDate(value: Date): Date {
  return new Date(value.getTime());
}

export function cloneNullableDate(value: Date | null | undefined): Date | null {
  return value === null || value === undefined ? null : new Date(value.getTime());
}
