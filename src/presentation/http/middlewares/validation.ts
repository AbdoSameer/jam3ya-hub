import type { RequestHandler } from 'express';
import { z, type ZodType } from 'zod';
import { BadRequestError } from '../../../domain/errors/AppError';

export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) return next(new BadRequestError('Request validation failed'));
    req.body = result.data;
    next();
  };
}
export const idSchema = z.string().regex(/^[0-9a-fA-F]{24}$/);
