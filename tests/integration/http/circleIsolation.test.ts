import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  IdempotencyRecordModel,
  OutboxEventModel,
  PaymentModel,
  PayoutModel,
} from '../../../src/infrastructure/db/models';
import { createHttpTestApi } from '../../helpers/httpApi';
import {
  HTTP_CONTRIBUTION_PIASTERS,
  createHttpCircleScenario,
  recordAllHttpPayments,
  recordHttpPayment,
} from '../../helpers/httpCircleScenario';
import { setupMongoTestDb, type MongoTestDb } from '../../helpers/mongoTestDb';

function expectHiddenFromCircle(response: request.Response, message = 'Circle not found'): void {
  expect(response.status).toBe(404);
  expect(response.body).toMatchObject({
    code: 'NOT_FOUND',
    message,
    correlationId: expect.any(String),
  });
}

function expectForbidden(response: request.Response): void {
  expect(response.status).toBe(403);
  expect(response.body).toMatchObject({
    code: 'FORBIDDEN',
    correlationId: expect.any(String),
  });
}

describe('circle membership isolation over HTTP', () => {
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

  it('hides circle B from a member of circle A across reads, mutations and idempotent writes', async () => {
    const api = createHttpTestApi();
    const scenarioA = await createHttpCircleScenario(api, { prefix: 'isolation-a' });
    const scenarioB = await createHttpCircleScenario(api, { prefix: 'isolation-b' });
    const attackerToken = scenarioA.memberA.accessToken;
    const otherUserId = new Types.ObjectId().toHexString();
    const paymentId = new Types.ObjectId().toHexString();
    const base = `/api/v1/circles/${scenarioB.circleId}`;

    const hiddenResponses = await Promise.all([
      request(api.app).get(base).set('Authorization', `Bearer ${attackerToken}`),
      request(api.app).get(`${base}/current-turn`).set('Authorization', `Bearer ${attackerToken}`),
      request(api.app)
        .get(`${base}/payments?cycleNumber=1`)
        .set('Authorization', `Bearer ${attackerToken}`),
      request(api.app).get(`${base}/payouts`).set('Authorization', `Bearer ${attackerToken}`),
      request(api.app)
        .patch(base)
        .set('Authorization', `Bearer ${attackerToken}`)
        .send({ name: 'Hijacked circle' }),
      request(api.app)
        .post(`${base}/members`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .send({ userId: otherUserId }),
      request(api.app)
        .put(`${base}/turns`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .send({ membershipIds: [scenarioB.memberAMembershipId] }),
      request(api.app).post(`${base}/activate`).set('Authorization', `Bearer ${attackerToken}`),
      request(api.app)
        .post(`${base}/payments`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .set('Idempotency-Key', 'attacker-payment')
        .send({
          payerTurnId: scenarioB.turnIds[0],
          cycleNumber: 1,
          amount: HTTP_CONTRIBUTION_PIASTERS,
        }),
      request(api.app)
        .post(`${base}/payments/${paymentId}/void`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .set('Idempotency-Key', 'attacker-void')
        .send({ reason: 'attack' }),
      request(api.app)
        .post(`${base}/payouts`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .set('Idempotency-Key', 'attacker-payout'),
      request(api.app)
        .post(`${base}/close-cycle`)
        .set('Authorization', `Bearer ${attackerToken}`)
        .set('Idempotency-Key', 'attacker-close'),
    ]);
    expect(hiddenResponses).toHaveLength(12);
    for (const response of hiddenResponses) {
      expectHiddenFromCircle(response);
    }

    expect(await PaymentModel.countDocuments()).toBe(0);
    expect(await PayoutModel.countDocuments()).toBe(0);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(0);
    expect(await OutboxEventModel.countDocuments()).toBe(2);

    const unchangedB = await request(api.app)
      .get(base)
      .set('Authorization', `Bearer ${scenarioB.organizer.accessToken}`);
    expect(unchangedB.status).toBe(200);
    expect(unchangedB.body.circle).toMatchObject({
      id: scenarioB.circleId,
      name: 'Circle isolation-b',
      status: 'active',
      currentCycle: 1,
    });
    expect(unchangedB.body.memberships).toHaveLength(3);
    expect(unchangedB.body.turns).toHaveLength(3);
    expect(
      (unchangedB.body.memberships as Array<{ userId: string }>).map((member) => member.userId),
    ).toEqual(
      expect.arrayContaining([
        scenarioB.organizer.userId,
        scenarioB.memberA.userId,
        scenarioB.memberB.userId,
      ]),
    );
  });

  it('lets members read their own circle but rejects organizer-only mutations with 403', async () => {
    const api = createHttpTestApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'org-only' });
    const memberToken = scenario.memberA.accessToken;
    const base = `/api/v1/circles/${scenario.circleId}`;

    const ownCircle = await request(api.app)
      .get(base)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(ownCircle.status).toBe(200);
    expect(ownCircle.body.circle.id).toBe(scenario.circleId);
    expect(ownCircle.body.memberships).toHaveLength(3);
    expect(ownCircle.body.turns).toHaveLength(3);

    const currentTurn = await request(api.app)
      .get(`${base}/current-turn`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(currentTurn.status).toBe(200);
    expect(currentTurn.body).toMatchObject({
      circleId: scenario.circleId,
      cycleNumber: 1,
      totalCycles: 3,
    });

    const payments = await request(api.app)
      .get(`${base}/payments`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(payments.status).toBe(200);
    expect(payments.body).toEqual({ payments: [] });

    const payouts = await request(api.app)
      .get(`${base}/payouts`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(payouts.status).toBe(200);
    expect(payouts.body).toEqual({ payouts: [] });

    const recordedByOrganizer = await recordHttpPayment(api, scenario, {
      payerTurnId: scenario.turnIds[0] as string,
      idempotencyKey: 'organizer-payment',
    });
    expect(recordedByOrganizer.status).toBe(201);
    const paymentId = recordedByOrganizer.body.payment.id as string;

    const forbiddenResponses = await Promise.all([
      request(api.app)
        .post(`${base}/payments`)
        .set('Authorization', `Bearer ${memberToken}`)
        .set('Idempotency-Key', 'member-payment')
        .send({
          payerTurnId: scenario.turnIds[1],
          cycleNumber: 1,
          amount: HTTP_CONTRIBUTION_PIASTERS,
        }),
      request(api.app)
        .post(`${base}/payouts`)
        .set('Authorization', `Bearer ${memberToken}`)
        .set('Idempotency-Key', 'member-payout'),
      request(api.app)
        .post(`${base}/close-cycle`)
        .set('Authorization', `Bearer ${memberToken}`)
        .set('Idempotency-Key', 'member-close'),
      request(api.app)
        .post(`${base}/payments/${paymentId}/void`)
        .set('Authorization', `Bearer ${memberToken}`)
        .set('Idempotency-Key', 'member-void')
        .send({ reason: 'member cannot void' }),
      request(api.app)
        .patch(base)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ name: 'Renamed by member' }),
      request(api.app)
        .post(`${base}/members`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ userId: new Types.ObjectId().toHexString() }),
      request(api.app)
        .put(`${base}/turns`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ membershipIds: [scenario.memberAMembershipId] }),
      request(api.app).post(`${base}/activate`).set('Authorization', `Bearer ${memberToken}`),
    ]);
    expect(forbiddenResponses).toHaveLength(8);
    for (const response of forbiddenResponses) {
      expectForbidden(response);
    }

    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await PayoutModel.countDocuments()).toBe(0);
    expect(await IdempotencyRecordModel.countDocuments()).toBe(1);
    expect(await OutboxEventModel.countDocuments()).toBe(2);

    const afterMemberAttempts = await request(api.app)
      .get(`${base}/payments`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(afterMemberAttempts.status).toBe(200);
    expect(afterMemberAttempts.body.payments).toHaveLength(1);
    expect(afterMemberAttempts.body.payments[0]).toMatchObject({
      id: paymentId,
      status: 'confirmed',
    });
  });

  it('closes a cycle through the route after payments and payout and replays the close safely', async () => {
    const api = createHttpTestApi();
    const scenario = await createHttpCircleScenario(api, { prefix: 'close-cycle' });
    const organizerToken = scenario.organizer.accessToken;
    const memberToken = scenario.memberA.accessToken;
    const base = `/api/v1/circles/${scenario.circleId}`;

    const closeBeforePayments = await request(api.app)
      .post(`${base}/close-cycle`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'close-cycle-1');
    expect(closeBeforePayments.status).toBe(422);
    expect(closeBeforePayments.body.message).toBe(
      'Cycle cannot close until every share has a confirmed payment',
    );

    await recordAllHttpPayments(api, scenario, 1);

    const closeBeforePayout = await request(api.app)
      .post(`${base}/close-cycle`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'close-cycle-1');
    expect(closeBeforePayout.status).toBe(422);
    expect(closeBeforePayout.body.message).toBe('Cycle cannot close until the payout is recorded');

    const payout = await request(api.app)
      .post(`${base}/payouts`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'payout-cycle-1');
    expect(payout.status).toBe(201);
    expect(payout.body.payout).toMatchObject({
      circleId: scenario.circleId,
      cycleNumber: 1,
      amount: HTTP_CONTRIBUTION_PIASTERS * 3,
      recipientTurnId: scenario.turnIds[0],
    });

    const payoutsAsMember = await request(api.app)
      .get(`${base}/payouts`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(payoutsAsMember.status).toBe(200);
    expect(payoutsAsMember.body.payouts).toHaveLength(1);

    const paymentId = (
      await PaymentModel.findOne({ circleId: scenario.circleId }).lean().exec()
    )?._id.toHexString();
    expect(paymentId).toEqual(expect.any(String));

    const voidAfterPayout = await request(api.app)
      .post(`${base}/payments/${paymentId}/void`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'void-after-payout')
      .send({ reason: 'too late' });
    expect(voidAfterPayout.status).toBe(409);
    expect(voidAfterPayout.body.message).toBe(
      'Payments cannot be voided after the payout is recorded',
    );
    expect(await IdempotencyRecordModel.countDocuments({ key: 'void-after-payout' })).toBe(0);
    expect(
      await PaymentModel.findById(paymentId)
        .lean()
        .exec()
        .then((payment) => payment?.status),
    ).toBe('confirmed');

    const closed = await request(api.app)
      .post(`${base}/close-cycle`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'close-cycle-1');
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      closedCycleNumber: 1,
      circle: {
        id: scenario.circleId,
        status: 'active',
        currentCycle: 2,
      },
    });
    expect(await OutboxEventModel.countDocuments({ type: 'cycle.closed' })).toBe(1);
    const outboxAfterClose = await OutboxEventModel.countDocuments();

    const replay = await request(api.app)
      .post(`${base}/close-cycle`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', 'close-cycle-1');
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(closed.body);
    expect(await OutboxEventModel.countDocuments()).toBe(outboxAfterClose);
    expect(await OutboxEventModel.countDocuments({ type: 'cycle.closed' })).toBe(1);
    expect(await IdempotencyRecordModel.countDocuments({ key: 'close-cycle-1' })).toBe(1);
    expect(await OutboxEventModel.countDocuments({ type: 'payment.recorded' })).toBe(3);
    expect(await OutboxEventModel.countDocuments({ type: 'payout.recorded' })).toBe(1);

    const circleAfterClose = await request(api.app)
      .get(base)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(circleAfterClose.status).toBe(200);
    expect(circleAfterClose.body.circle).toMatchObject({
      status: 'active',
      currentCycle: 2,
    });

    const cycleOnePayments = await request(api.app)
      .get(`${base}/payments?cycleNumber=1`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(cycleOnePayments.status).toBe(200);
    expect(cycleOnePayments.body.payments).toHaveLength(3);

    const cycleTwoPayments = await request(api.app)
      .get(`${base}/payments?cycleNumber=2`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(cycleTwoPayments.status).toBe(200);
    expect(cycleTwoPayments.body.payments).toHaveLength(0);

    const badQuery = await request(api.app)
      .get(`${base}/payments?cycleNumber=0`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(badQuery.status).toBe(400);
    expect(badQuery.body).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'cycleNumber query must be a positive integer',
    });
  });
});
