import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadEnv } from '../../../src/config/env';
import {
  TEST_JWT_SECRET,
  TEST_PASSWORD,
  createHttpTestApi,
  refreshCookieFrom,
} from '../../helpers/httpApi';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('auth HTTP routes', () => {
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

  it('registers a user without leaking the hash and rejects duplicate or escalated input', async () => {
    const api = createHttpTestApi();

    const registered = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: '  Member@Example.com ', password: TEST_PASSWORD });

    expect(registered.status).toBe(201);
    expect(registered.body).toEqual({
      user: {
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        email: 'member@example.com',
        platformRole: 'user',
      },
    });
    expect(JSON.stringify(registered.body)).not.toMatch(/password|scrypt/i);

    const duplicate = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: 'member@example.com', password: TEST_PASSWORD });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({
      code: 'CONFLICT',
      message: 'Email is already registered',
    });
    expect(duplicate.body.correlationId).toMatch(UUID_PATTERN);

    const escalation = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: 'admin@example.com', password: TEST_PASSWORD, platformRole: 'admin' });
    expect(escalation.status).toBe(400);
    expect(escalation.body).toMatchObject({ code: 'BAD_REQUEST' });

    const invalid = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: 'not-an-email', password: 'short' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('BAD_REQUEST');

    const stored = await api.deps.users.findByEmail('member@example.com');
    expect(stored?.passwordHash).not.toContain(TEST_PASSWORD);
  });

  it('logs in with an httpOnly strict refresh cookie and bearer access token', async () => {
    const api = createHttpTestApi();
    const signUp = await api.signUp({ email: 'member@example.com' });
    expect(signUp.accessToken).toEqual(expect.any(String));

    const response = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'MEMBER@example.com', password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ accessToken: expect.any(String) });
    const setCookie = response.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie);
    expect(cookieHeader).toMatch(/refresh_token=/);
    expect(cookieHeader).toMatch(/HttpOnly/);
    expect(cookieHeader).toMatch(/SameSite=Strict/);
    expect(cookieHeader).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookieHeader).toMatch(/Expires=/);
    expect(cookieHeader).not.toMatch(/Secure/);
    expect(JSON.stringify(response.body)).not.toContain('refresh_token');

    const wrongPassword = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'member@example.com', password: 'wrong-password' });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body).toEqual({
      code: 'UNAUTHENTICATED',
      message: 'Invalid email or password',
      correlationId: expect.stringMatching(UUID_PATTERN),
    });
    expect(wrongPassword.headers['set-cookie']).toBeUndefined();

    const unknownEmail = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'missing@example.com', password: TEST_PASSWORD });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.message).toBe('Invalid email or password');
  });

  it('marks the refresh cookie Secure in production', async () => {
    const api = createHttpTestApi({
      env: loadEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://prod-db.internal:27017/jam3ya_hub',
        JWT_ACCESS_SECRET: TEST_JWT_SECRET,
        CORS_ORIGIN: 'https://app.example.com',
      }),
    });

    const registered = await request(api.app)
      .post('/api/v1/auth/register')
      .send({ email: 'prod@example.com', password: TEST_PASSWORD });
    expect(registered.status).toBe(201);

    const login = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'prod@example.com', password: TEST_PASSWORD });
    expect(login.status).toBe(200);
    const cookieHeader = (login.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookieHeader).toMatch(/HttpOnly/);
    expect(cookieHeader).toMatch(/Secure/);
    expect(cookieHeader).toMatch(/SameSite=Strict/);
  });

  it('rotates refresh tokens, rejects reuse, and revokes them on logout', async () => {
    const api = createHttpTestApi();
    const signUp = await api.signUp({ email: 'member@example.com' });

    const refreshed = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', signUp.refreshCookie);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toEqual({ accessToken: expect.any(String) });
    expect(refreshed.body.accessToken).not.toBe(signUp.accessToken);
    const nextCookie = refreshCookieFrom(refreshed);
    expect(nextCookie).not.toBe(signUp.refreshCookie);

    const protectedRequest = await request(api.app)
      .post('/api/v1/circles')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .send({
        name: 'Family circle',
        contributionAmount: 15000,
        frequency: 'monthly',
        startDate: '2026-03-10T16:00:00.000Z',
      });
    expect(protectedRequest.status).toBe(201);

    const reuse = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', signUp.refreshCookie);
    expect(reuse.status).toBe(401);
    expect(reuse.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    const clearedOnReuse = (reuse.headers['set-cookie'] as unknown as string[]).join(';');
    expect(clearedOnReuse).toMatch(/refresh_token=;/);
    expect(clearedOnReuse).toMatch(/Expires=Thu, 01 Jan 1970/);

    const logout = await request(api.app).post('/api/v1/auth/logout').set('Cookie', nextCookie);
    expect(logout.status).toBe(204);
    const clearedOnLogout = (logout.headers['set-cookie'] as unknown as string[]).join(';');
    expect(clearedOnLogout).toMatch(/refresh_token=;/);
    expect(clearedOnLogout).toMatch(/Path=\/api\/v1\/auth/);

    const afterLogout = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', nextCookie);
    expect(afterLogout.status).toBe(401);

    const logoutWithoutCookie = await request(api.app).post('/api/v1/auth/logout');
    expect(logoutWithoutCookie.status).toBe(204);
  });

  it('requires the refresh cookie for refresh and rejects access tokens passed without it', async () => {
    const api = createHttpTestApi();
    const signUp = await api.signUp({ email: 'member@example.com' });

    const noCookie = await request(api.app).post('/api/v1/auth/refresh');
    expect(noCookie.status).toBe(401);
    expect(noCookie.body.message).toBe('Refresh token is missing');

    const bearerOnly = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Authorization', `Bearer ${signUp.accessToken}`);
    expect(bearerOnly.status).toBe(401);

    const badCookie = await request(api.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', 'refresh_token=not-a-real-token');
    expect(badCookie.status).toBe(401);
  });

  it('rejects missing, malformed and invalid bearer tokens on protected routes', async () => {
    const api = createHttpTestApi();

    for (const header of [undefined, 'Bearer', 'Basic abc', 'Bearer not-a-jwt', 'Bearer a.b.c']) {
      const requestBuilder = request(api.app).get('/api/v1/circles/aaaaaaaaaaaaaaaaaaaaaaaa');
      if (header !== undefined) {
        requestBuilder.set('Authorization', header);
      }
      const response = await requestBuilder;
      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        code: 'UNAUTHENTICATED',
        message: 'Authentication is required',
        correlationId: expect.stringMatching(UUID_PATTERN),
      });
    }
  });

  it('enforces the CORS allowlist with credentials and preflight support', async () => {
    const api = createHttpTestApi();

    const allowed = await request(api.app).get('/health').set('Origin', 'http://allowed.test');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://allowed.test');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const disallowed = await request(api.app).get('/health').set('Origin', 'http://evil.test');
    expect(disallowed.status).toBe(403);
    expect(disallowed.body).toEqual({
      code: 'FORBIDDEN',
      message: 'Origin is not allowed by CORS',
      correlationId: expect.stringMatching(UUID_PATTERN),
    });
    expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();

    const preflight = await request(api.app)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://allowed.test')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('http://allowed.test');
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');
  });

  it('sets security headers and maps malformed or oversized JSON bodies', async () => {
    const api = createHttpTestApi();

    const health = await request(api.app).get('/health');
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect(health.headers['x-correlation-id']).toMatch(UUID_PATTERN);

    const malformed = await request(api.app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('INVALID_JSON');

    const oversized = await request(api.app)
      .post('/api/v1/auth/login')
      .send({ email: 'member@example.com', password: 'x'.repeat(110_000) });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(oversized.body.correlationId).toMatch(UUID_PATTERN);
  });

  it('marks the refresh cookie Secure in production while keeping it httpOnly and strict', async () => {
    const testApi = createHttpTestApi();
    await testApi.signUp({ email: 'secure-cookie@example.com' });
    const productionApi = createHttpTestApi({
      env: loadEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://db.internal:27017/jam3ya_hub',
        REDIS_URL: 'redis://127.0.0.1:6379',
        JWT_ACCESS_SECRET: TEST_JWT_SECRET,
        CORS_ORIGIN: 'https://app.jam3ya.test',
      }),
    });

    const login = await request(productionApi.app)
      .post('/api/v1/auth/login')
      .send({ email: 'secure-cookie@example.com', password: TEST_PASSWORD });
    expect(login.status).toBe(200);
    const setCookie = login.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie);
    expect(cookieHeader).toMatch(/refresh_token=/);
    expect(cookieHeader).toMatch(/Secure/);
    expect(cookieHeader).toMatch(/HttpOnly/);
    expect(cookieHeader).toMatch(/SameSite=Strict/);
    expect(cookieHeader).toMatch(/Path=\/api\/v1\/auth/);

    const refresh = await request(productionApi.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookieFrom(login));
    expect(refresh.status).toBe(200);
    const refreshedCookie = refresh.headers['set-cookie'];
    const refreshedHeader = Array.isArray(refreshedCookie)
      ? refreshedCookie.join(';')
      : String(refreshedCookie);
    expect(refreshedHeader).toMatch(/Secure/);
  });
});
