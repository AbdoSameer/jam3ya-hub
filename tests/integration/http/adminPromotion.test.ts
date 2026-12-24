import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PromoteAdminUseCase } from '../../../src/application/use-cases/admin/PromoteAdminUseCase';
import { TEST_PASSWORD, createHttpTestApi, refreshCookieFrom } from '../../helpers/httpApi';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

describe('platform admin promotion HTTP flow', () => {
  let mongo: MongoTestDb;

  beforeAll(async () => {
    mongo = await setupMongoTestDb();
  });

  beforeEach(async () => {
    await mongo.clear();
  });

  afterAll(async () => {
    await mongo.stop();
  });

  it('keeps public registration as user and grants admin access only after CLI-equivalent promotion and re-login', async () => {
    const api = createHttpTestApi();

    const registered = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin@jam3ya.local', password: TEST_PASSWORD });
    expect(registered.status).toBe(201);
    expect(registered.body).toEqual({
      user: {
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        email: 'admin@jam3ya.local',
        platformRole: 'user',
      },
    });

    const escalation = await request(api.app).post('/api/v1/auth/register').send({
      email: 'escalation@jam3ya.local',
      password: TEST_PASSWORD,
      platformRole: 'admin',
    });
    expect(escalation.status).toBe(400);
    expect(escalation.body).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Request validation failed',
    });
    await expect(api.deps.users.findByEmail('escalation@jam3ya.local')).resolves.toBeNull();

    const firstLogin = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@jam3ya.local', password: TEST_PASSWORD });
    expect(firstLogin.status).toBe(200);
    const userToken = firstLogin.body.accessToken as string;
    expect(api.tokens.verifyAccessToken(userToken)).toMatchObject({
      sub: registered.body.user.id,
      role: 'user',
    });

    const forbiddenBeforePromotion = await request(api.app)
      .get('/api/v1/admin/dead-letters')
      .set('Authorization', `Bearer ${userToken}`);
    expect(forbiddenBeforePromotion.status).toBe(403);
    expect(forbiddenBeforePromotion.body).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Only a platform admin can inspect the dead letter queue',
    });

    const promoted = await new PromoteAdminUseCase({
      users: api.deps.users,
      clock: api.deps.clock,
    }).execute({ email: 'admin@jam3ya.local' });
    expect(promoted).toEqual({
      user: {
        id: registered.body.user.id,
        email: 'admin@jam3ya.local',
        platformRole: 'admin',
      },
      changed: true,
    });

    // Existing access tokens keep their signed role until a new token is issued.
    const stillForbidden = await request(api.app)
      .get('/api/v1/admin/dead-letters')
      .set('Authorization', `Bearer ${userToken}`);
    expect(stillForbidden.status).toBe(403);

    const adminLogin = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@jam3ya.local', password: TEST_PASSWORD });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.accessToken as string;
    expect(adminToken).not.toBe(userToken);
    expect(api.tokens.verifyAccessToken(adminToken)).toMatchObject({
      sub: registered.body.user.id,
      role: 'admin',
    });

    const allowed = await request(api.app)
      .get('/api/v1/admin/dead-letters')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ deadLetters: [] });

    const refreshed = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookieFrom(adminLogin));
    expect(refreshed.status).toBe(200);
    expect(api.tokens.verifyAccessToken(refreshed.body.accessToken as string)).toMatchObject({
      sub: registered.body.user.id,
      role: 'admin',
    });
  });
});
