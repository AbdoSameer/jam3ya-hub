import { randomBytes, createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { BadRequestError, UnauthenticatedError } from '../../../domain/errors/AppError';
import { UserModel, RefreshTokenModel } from '../../../infrastructure/db/models';
import { hashPassword, verifyPassword } from '../../../infrastructure/auth/password';
import { signAccessToken } from '../../../infrastructure/auth/jwt';
import { validateBody } from '../middlewares/validation';
import { rateLimit } from '../middlewares/rateLimit';
import type { RedisClient } from '../../../infrastructure/redis/redisClient';
import type { Logger } from '../../../infrastructure/observability/logger';

const authBody = z
  .object({
    email: z
      .string()
      .email()
      .transform((v) => v.toLowerCase()),
    password: z.string().min(8).max(200),
  })
  .strict();
const refreshPath = '/api/v1/auth';
const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict' as const,
  path: refreshPath,
};

export function createAuthRouter(secret: string, redis?: RedisClient, logger?: Logger): Router {
  const router = Router();
  if (redis && logger) router.use(rateLimit(redis, logger, true, 20));
  router.post('/register', validateBody(authBody), async (req, res, next) => {
    try {
      const existing = await UserModel.findOne({ email: req.body.email }).lean().exec();
      if (existing) throw new BadRequestError('Email is already registered');
      const now = new Date();
      const user = await UserModel.create({
        email: req.body.email,
        passwordHash: await hashPassword(req.body.password),
        platformRole: 'user',
        createdAt: now,
        updatedAt: now,
      });
      res.status(201).json({
        user: { id: user._id.toHexString(), email: user.email, platformRole: user.platformRole },
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/login', validateBody(authBody), async (req, res, next) => {
    try {
      const user = await UserModel.findOne({ email: req.body.email })
        .select('+passwordHash')
        .lean()
        .exec();
      if (!user || !(await verifyPassword(req.body.password, user.passwordHash)))
        throw new UnauthenticatedError('Invalid email or password');
      const raw = randomBytes(48).toString('base64url');
      await RefreshTokenModel.create({
        userId: user._id,
        tokenHash: createHash('sha256').update(raw).digest('hex'),
        expiresAt: new Date(Date.now() + 30 * 86400000),
        revokedAt: null,
      });
      res
        .cookie('refresh_token', raw, cookieOptions)
        .json({ accessToken: signAccessToken(user._id.toHexString(), user.platformRole, secret) });
    } catch (error) {
      next(error);
    }
  });
  router.post('/refresh', async (req, res, next) => {
    try {
      const raw = req.cookies?.refresh_token as string | undefined;
      if (!raw) throw new UnauthenticatedError();
      const tokenHash = createHash('sha256').update(raw).digest('hex');
      const token = await RefreshTokenModel.findOne({
        tokenHash,
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      }).exec();
      if (!token) throw new UnauthenticatedError('Refresh token is invalid');
      token.revokedAt = new Date();
      await token.save();
      const user = await UserModel.findById(token.userId).lean().exec();
      if (!user) throw new UnauthenticatedError();
      const nextRaw = randomBytes(48).toString('base64url');
      await RefreshTokenModel.create({
        userId: user._id,
        tokenHash: createHash('sha256').update(nextRaw).digest('hex'),
        expiresAt: new Date(Date.now() + 30 * 86400000),
        revokedAt: null,
      });
      res
        .cookie('refresh_token', nextRaw, cookieOptions)
        .json({ accessToken: signAccessToken(user._id.toHexString(), user.platformRole, secret) });
    } catch (error) {
      next(error);
    }
  });
  router.post('/logout', async (req, res, next) => {
    try {
      const raw = req.cookies?.refresh_token as string | undefined;
      if (raw)
        await RefreshTokenModel.updateOne(
          { tokenHash: createHash('sha256').update(raw).digest('hex'), revokedAt: null },
          { $set: { revokedAt: new Date() } },
        );
      res.clearCookie('refresh_token', cookieOptions);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  return router;
}
