# Jam3ya Hub

Jam3ya Hub is a rotating savings-circle management API. It models users,
circles, memberships, ordered payout turns, cycle payments, payouts, reminders,
and the state transitions needed to close a circle. The repository contains an
HTTP API and a separate background worker; it does not contain a browser
frontend.

## System overview and live deployment

**Live URL:** [http://51.20.38.222/](http://51.20.38.222/)
**API base path:** `/api/v1`
**Health paths:** `/health` and `/ready` (root-level, not under `/api/v1`)

The application uses a layered architecture:

```text
HTTP clients / Postman / frontend [TBD - verify]
                |
                v
AWS host at 51.20.38.222 [hosting process and reverse proxy: TBD - verify]
                |
                v
Express API :3000
  ├── auth, circle, payment, admin, and SSE routes
  ├── validation, auth, CORS, Helmet, correlation IDs, rate limiting
  └── application use cases
       ├── MongoDB: users, circles, memberships, turns, payments, payouts,
       │           refresh tokens, idempotency records, and outbox events
       └── Redis: rate-limit counters, idempotency locks, BullMQ, Pub/Sub
                ^
                |
        separate Node worker
        ├── outbox relay and domain-event jobs
        ├── payment-reminder schedulers/jobs
        └── dead-letter capture and sweep
```

The checked-in Docker configuration exposes the API as host port `3000` and
does not configure a reverse proxy or TLS termination. Whether the live HTTP
endpoint forwards port 80 to port 3000, and which AWS compute product,
security group, process supervisor, and web server are used, is
`[TBD - verify]`.

## Capabilities and module breakdown

### HTTP surface

All protected endpoints require a JWT in
`Authorization: Bearer <access-token>`. Circle-scoped endpoints check
membership and intentionally return `404` for non-members to avoid exposing
circle existence.

| Area | Endpoints | Purpose and authorization |
|---|---|---|
| Liveness/readiness | `GET /health`, `GET /ready` | Liveness returns `{"status":"ok"}`. Readiness checks the MongoDB connection and returns `503` when it is unavailable. |
| Authentication | `POST /api/v1/auth/register`, `/login`, `/refresh`, `/logout` | Registers users, issues 15-minute HMAC-SHA256 access tokens, rotates 30-day refresh tokens, and revokes refresh tokens. |
| Circle lifecycle | `POST /api/v1/circles`, `GET/PATCH /api/v1/circles/:circleId`, `POST .../members`, `PUT .../turns`, `POST .../activate` | Creates and configures draft circles, adds members, assigns ordered shares/turns, and activates a circle. The organizer owns write operations. |
| Current state and history | `GET .../:circleId/current-turn`, `/payments`, `/payouts` | Returns the active cycle’s turn and the circle’s payment/payout history. |
| Payments and cycles | `POST .../:circleId/payments`, `POST .../payments/:paymentId/void`, `POST .../payouts`, `POST .../close-cycle` | Records or voids current-cycle payments, records the current recipient’s payout, and advances or completes the cycle. These writes require an `Idempotency-Key`. |
| Realtime | `GET .../:circleId/stream` | Authenticated Server-Sent Events stream backed by Redis Pub/Sub. Membership is checked before opening and periodically while connected. |
| Platform operations | `GET /api/v1/admin/dead-letters`, `POST .../dead-letters/:dlqJobId/replay` | Lists and replays failed BullMQ jobs. Requires JWT `role: "admin"`. |

### Domain and application layers

- `src/domain/entities/` contains `User`, `Circle`, `Membership`, `Turn`,
  `Payment`, `Payout`, `RefreshToken`, `IdempotencyRecord`, and `OutboxEvent`.
  These represent business state rather than HTTP or database concerns.
- `src/domain/value-objects/Money.ts` keeps monetary values as positive safe
  integer minor units (the API examples use piasters), avoiding floating-point
  arithmetic for contributions and payouts.
- `src/domain/services/schedule.ts` calculates weekly/monthly due dates using
  the `Africa/Cairo` wall clock. Monthly dates clamp to the last valid day of a
  shorter month.
- `src/application/use-cases/` holds the workflows for authentication, circle
  lifecycle, membership, turns, payments, payouts, reminders, and dead-letter
  administration. This keeps business rules independent of Express and
  Mongoose.
- `src/application/ports/` defines repository, token, clock, queue, event,
  notification, unit-of-work, and idempotency interfaces. Infrastructure
  implementations can therefore be substituted in unit tests.

### Persistence and consistency

- MongoDB/Mongoose repositories persist the nine model families, including
  unique identity/state indexes and a 24-hour TTL index for idempotency
  records.
- `MongoUnitOfWork` uses Mongoose transactions with snapshot read concern and
  majority write concern. AsyncLocalStorage propagates the active transaction
  session to repository calls.
- State-changing use cases write the business record and an outbox event in
  one MongoDB transaction. The four idempotent write routes also persist the
  idempotency response in that transaction.
- Production disables automatic index creation; run
  `npm run db:sync-indexes` as a deployment operation when indexes are changed.

### Redis, queues, and events

- Redis provides fixed-window rate-limit counters: 20 requests/minute for
  `/api/v1/auth*` and 120 requests/minute for other paths. Write/auth requests
  fail closed with `503` if the rate-limit store is unavailable; ordinary
  reads fail open.
- Redis `SET NX PX` locks protect in-flight idempotent operations for 30
  seconds. Completed responses are retained in MongoDB for 24 hours.
- The worker polls pending outbox rows every second, claims up to 100 rows,
  enqueues deterministic `domain-events` jobs, publishes the event to
  `jam3ya:circle:<circleId>`, and then marks the row published. The sequence
  provides at-least-once delivery; `eventId` is the deduplication key.
- Event types currently emitted are `circle.activated`, `payment.recorded`,
  `payment.voided`, `payout.recorded`, and `cycle.closed`.
- BullMQ uses `domain-events`, `payment-reminders`, and `dead-letter` queues.
  Jobs retry five times with exponential backoff beginning at 60 seconds and
  jitter. The current domain-event consumer logs delivery; no external event
  consumer is implemented in this repository.
- Reminder scheduling creates one BullMQ scheduler per active circle with
  reminders enabled. It runs at `09:00` in `Africa/Cairo`, plans reminders for
  unpaid turns, and re-checks eligibility before logging a notification.
  `LogNotificationAdapter` only logs `Payment reminder sent`; email/SMS
  delivery is not implemented.
- Failed final jobs are copied to the dead-letter queue with deterministic IDs.
  The admin API can replay a job once; a 30-second sweep covers failures during
  the copy operation.

### Middleware and observability

Express disables `x-powered-by`, applies Helmet, configured CORS with
credentials, JSON body parsing capped at 100 KB, cookie parsing, correlation
IDs, structured HTTP logging, rate limiting, a 404 handler, and a centralized
error handler.

`X-Correlation-ID` accepts a UUID or is generated by the server. The value is
echoed in responses, error envelopes, outbox events, and worker logs. Errors
use the shape:

```json
{
  "code": "UNPROCESSABLE_ENTITY",
  "message": "Idempotency-Key was reused with a different request",
  "correlationId": "00000000-0000-0000-0000-000000000000"
}
```

## Real-world workflows

### 1. Register, log in, and call a protected endpoint

```bash
curl -i -c cookies.txt -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"organizer@example.com","password":"correct-horse-battery"}'

curl -i -c cookies.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"organizer@example.com","password":"correct-horse-battery"}'
```

The login response is `200 {"accessToken":"..."}` and sets the opaque refresh
token in an `httpOnly`, `sameSite=strict` cookie. The refresh token is never
returned in JSON. Use the access token as follows:

```bash
curl -i http://localhost:3000/api/v1/circles/CIRCLE_ID \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

To renew the access token, preserve the cookie:

```bash
curl -i -b cookies.txt -c cookies.txt -X POST \
  http://localhost:3000/api/v1/auth/refresh
```

Refresh tokens rotate transactionally. Reusing a rotated token returns `401`
and clears the cookie. Logout is idempotent and returns `204`, even without a
cookie.

### 2. Create and activate a circle

An authenticated user creates a draft circle and becomes its organizer:

```bash
curl -i -X POST http://localhost:3000/api/v1/circles \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"January savings","contributionAmount":15000,"frequency":"monthly","startDate":"2026-01-15T09:00:00.000Z","reminderSettings":{"enabled":true,"daysBeforeDue":3}}'
```

The organizer then adds existing users, supplies the membership IDs in payout
order, and activates the circle:

```bash
curl -i -X PUT http://localhost:3000/api/v1/circles/CIRCLE_ID/turns \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"membershipIds":["MEMBERSHIP_1","MEMBERSHIP_2","MEMBERSHIP_3"]}'

curl -i -X POST http://localhost:3000/api/v1/circles/CIRCLE_ID/activate \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

Activation requires at least one turn and contiguous turn positions. It starts
cycle 1 and emits `circle.activated`.

### 3. Record a payment safely across retries

Payment recording requires the active cycle, the exact contribution amount, a
turn belonging to the circle, organizer authorization, and an idempotency key:

```bash
curl -i -X POST http://localhost:3000/api/v1/circles/CIRCLE_ID/payments \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: payment-cycle-1-turn-1" \
  -d '{"payerTurnId":"TURN_ID","cycleNumber":1,"amount":15000}'
```

Repeating the same route, key, and body returns the stored response without
creating another payment or outbox event. Reusing the key with a different body
returns `422`. A concurrent request with the same key returns `409`.

The organizer must record a payout for the current turn, ensure every turn has
a confirmed payment, and close the cycle:

```bash
curl -i -X POST http://localhost:3000/api/v1/circles/CIRCLE_ID/payouts \
  -H "Authorization: Bearer ACCESS_TOKEN" `
  -H "Idempotency-Key: payout-cycle-1"

curl -i -X POST http://localhost:3000/api/v1/circles/CIRCLE_ID/close-cycle \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -H "Idempotency-Key: close-cycle-1"
```

Closing advances `currentCycle`, or changes the circle to `completed` after
the final turn. Missing payments, missing payout, non-current-cycle writes,
duplicate payouts, and invalid state transitions are rejected.

### 4. Consume live circle updates

Clients that can set an Authorization header can open the SSE stream:

```bash
curl -N http://localhost:3000/api/v1/circles/CIRCLE_ID/stream \
  -H "Accept: text/event-stream" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

The stream sends a connection comment, 15-second heartbeats, and event frames
with `id`, `event`, and JSON `data`. It does not replay missed events; a client
must refetch circle state after reconnecting. A token expiry or membership
removal closes the stream. A user may hold at most five concurrent streams.
The browser `EventSource` API cannot send this Bearer header, so a fetch-based
SSE client is required unless the client architecture supplies another
authenticated transport.

### 5. Operate a failed background job

First promote an already registered account through the operator-only CLI:

```bash
npm run admin:promote -- admin@example.com
# Or: ADMIN_EMAIL=admin@example.com npm run admin:promote
```

The user must log in again because the platform role is embedded in the JWT.
An administrator can then inspect and replay a dead-letter job:

```bash
curl -i http://localhost:3000/api/v1/admin/dead-letters \
  -H "Authorization: Bearer ADMIN_ACCESS_TOKEN"

curl -i -X POST \
  http://localhost:3000/api/v1/admin/dead-letters/DLQ_JOB_ID/replay \
  -H "Authorization: Bearer ADMIN_ACCESS_TOKEN"
```

There is no HTTP endpoint for promoting platform admins.

## Architecture and data flow

```mermaid
flowchart LR
    C[HTTP client] --> H[Live AWS host<br/>51.20.38.222<br/>proxy: TBD]
    H --> A[Express API<br/>Node 24 :3000]
    A --> M[(MongoDB)]
    A --> R[(Redis)]
    A --> O[Outbox event<br/>same Mongo transaction]
    O --> W[Worker<br/>Node process]
    W --> Q[BullMQ queues<br/>Redis]
    W --> P[Redis Pub/Sub<br/>circle channel]
    P --> S[SSE gateway]
    S --> C
    W --> N[Log notification adapter]
```

The API and worker are separate processes but share the same environment
configuration and MongoDB/Redis services. The checked-in `compose.yml` runs
`mongo:8.0`, `redis:7.4-alpine`, one API container, and one worker container.
MongoDB and Redis are internal Compose services; only API port 3000 is
published.

## Local setup and configuration

### Prerequisites

- Node.js `>=24.14.1 <25`.
- MongoDB reachable through `MONGODB_URI`. Because the application uses
  transactions with snapshot/majority settings, MongoDB must support
  transactions (a replica set or MongoDB Atlas deployment). The Compose file
  starts a plain single `mongo:8.0` service and does not itself configure a
  replica set; configure it separately or use a transaction-capable MongoDB
  instance.
- Redis 7.x or compatible Redis reachable through `REDIS_URL`.

### Environment

Copy the example and replace values as appropriate:

```bash
cp .env.example .env
npm ci
```

| Variable | Default | Rules |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test`, or `production`. |
| `PORT` | `3000` | Integer from 1 through 65535. |
| `MONGODB_URI` | none | Required; `mongodb://...` or `mongodb+srv://...`. |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Must use `redis://` or `rediss://`. |
| `JWT_ACCESS_SECRET` | development-only value | At least 32 characters. Production rejects the default and placeholder values. Generate a secret; do not commit it. |
| `CORS_ORIGIN` | `http://localhost:3000` | Comma-separated HTTP(S) origins. Credentials are enabled. |
| `TRUST_PROXY` | `loopback` | `false`, `true`, a hop count, or an Express subnet/name. |
| `ADMIN_EMAIL` | unset | Optional CLI-only input used when `admin:promote` has no email argument. |

For PowerShell, use `$env:NAME = "value"` instead of `NAME=value`. The
application validates this configuration at startup and exits on invalid
values.

### Run

```bash
# API in watch mode
npm run dev

# Worker in a second terminal
npm run worker
```

The API defaults to `http://localhost:3000`. Verify both process and database
readiness:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

Build and run compiled output:

```bash
npm run build
npm run start
npm run worker:start
```

Synchronize production indexes explicitly:

```bash
npm run db:sync-indexes
```

Run the checked-in validation suite:

```bash
npm run typecheck
npm run lint
npm test
```

### Docker Compose

```bash
JWT_ACCESS_SECRET="$(openssl rand -base64 32)" docker compose up --build
```

The API is published at `http://localhost:3000`. The worker runs
`dist/worker.js`; MongoDB and Redis data use the named volumes
`mongo-data` and `redis-data`. The Compose file requires
`JWT_ACCESS_SECRET` and accepts `CORS_ORIGIN` and `TRUST_PROXY` overrides.
Confirm the MongoDB transaction prerequisite before relying on Compose for
write workflows.

The repository also contains a Postman collection and local environment under
`postman/`. `API_TESTING_CONTEXT.md` documents the full endpoint inventory and
the collection’s run order.

## AWS deployment and operations

### Verified from the repository

- The application is intended to run on Node 24.14.1; the Dockerfile uses
  `node:24.14.1-bookworm-slim`.
- The image builds TypeScript into `dist/`, prunes development dependencies,
  runs as the non-root `node` user, and exposes container port 3000.
- The API command is `node dist/server.js`; the worker command is
  `node dist/worker.js`.
- Both processes handle `SIGTERM`/`SIGINT`. The API stops accepting new
  connections, waits up to 10 seconds before forcing connection closure, then
  closes queues/Redis and MongoDB. The worker closes its container on shutdown.
- `/health` is a process liveness check. `/ready` reports readiness only when
  MongoDB is connected.
- Logs are structured through the repository’s Winston logger and include
  request/correlation context. Log aggregation destination is
  `[TBD - verify]`.

### Not present in the repository

The following live-host facts cannot be established from this codebase:

- AWS service/instance type, region, operating-system image, and deployment
  account: `[TBD - verify]`.
- Whether Docker Compose, ECS, systemd, PM2, or another process manager runs
  the API and worker: `[TBD - verify]`.
- Nginx/Apache/ALB/reverse-proxy configuration and the forwarding rule from
  port 80 to port 3000: `[TBD - verify]`.
- HTTPS/TLS certificates, domain name, renewal mechanism, and redirect policy:
  `[TBD - verify]`. The published URL is currently HTTP.
- Security-group rules, host firewall rules, SSH policy, MongoDB/Redis
  placement, backups, monitoring, alerting, and log retention:
  `[TBD - verify]`.
- CI/CD source, image registry, release approvals, rollback mechanism, and
  zero-downtime strategy: `[TBD - verify]`.

### Minimum production update procedure

The following is a safe application-level sequence, not a claim about the
current AWS runbook:

1. Build and test the image:
   ```bash
   npm ci
   npm run typecheck
   npm run lint
   npm test
   docker build -t jam3ya-hub:<release> .
   ```
2. Provide production values through the host’s secret mechanism
   (`JWT_ACCESS_SECRET`, `MONGODB_URI`, `REDIS_URL`, and `CORS_ORIGIN`);
   the repository does not specify that mechanism, so it is
   `[TBD - verify]`.
3. Deploy the API and worker from the same release artifact. Run
   `npm run db:sync-indexes` against the target database when index definitions
   change.
4. Check `GET /health` and `GET /ready`, then exercise a non-destructive
   authenticated smoke test.
5. Confirm worker logs show startup and that new outbox events receive
   `publishedAt`. Rollback by redeploying the previous known-good image or
   release using the host’s deployment mechanism (`[TBD - verify]`).

### Hardening required before treating the live endpoint as production-ready

- Put the service behind HTTPS/TLS and redirect HTTP to HTTPS.
- Restrict AWS ingress to the reverse proxy/load balancer and administrative
  access; do not expose MongoDB or Redis publicly.
- Store secrets in AWS Secrets Manager, SSM Parameter Store, or an equivalent
  audited secret store; never put them in an image, repository, or shell
  history.
- Set `CORS_ORIGIN` to the actual frontend origin rather than a broad
  development value, and set `TRUST_PROXY` only to the known proxy topology.
- Configure backups and restore tests for MongoDB and Redis persistence
  requirements.
- Add external monitoring for `/health`, `/ready`, worker liveness, queue
  depth, dead-letter count, MongoDB/Redis errors, and certificate expiry.

## Engineering trade-offs and known limitations

- **MongoDB transactions require transaction-capable deployment.** The
  application favors atomic business/outbox/idempotency writes, but the
  checked-in single-node Compose MongoDB is not configured as a replica set.
- **At-least-once event delivery.** A worker crash between publishing and
  marking an outbox event can cause a duplicate event. Consumers must
  deduplicate by `eventId`; the in-repository event worker currently only logs.
- **Notification delivery is a log adapter.** Reminder jobs validate
  eligibility and produce logs, but no email, SMS, push, or provider
  integration exists.
- **SSE is live-only.** Events are not replayed and there is no event cursor
  recovery. Clients must refetch state after reconnecting.
- **JWT access tokens are short-lived but stateless.** A role change does not
  alter already issued access-token claims; the user must log in or refresh.
  Refresh tokens are stored as hashes and rotated transactionally.
- **No frontend is included.** The repository provides the API, worker, a
  Postman collection, and curl examples; browser application behavior is
  `[TBD - verify]`.
- **No external payment gateway is integrated.** Payment endpoints record
  circle ledger state; they do not move money or verify bank/card settlement.
- **Operational deployment is under-specified.** AWS process supervision,
  reverse proxy, TLS, backups, observability export, and rollback automation
  must be verified and documented from the live infrastructure.

## Repository map

```text
src/
  domain/          entities, value objects, schedule, errors
  application/     use cases, DTOs, ports, domain events
  presentation/    Express routes, middleware, SSE gateway
  infrastructure/  MongoDB, Redis, BullMQ, outbox, auth, logging
  app.ts           Express composition
  server.ts        API entry point and graceful shutdown
  worker.ts        background-worker entry point
tests/
  unit/            isolated domain, application, middleware, and infrastructure tests
  integration/     HTTP, MongoDB, Redis, queue, SSE, and lifecycle tests
docs/
  http-examples.md
postman/
  jam3ya-hub.postman_collection.json
  jam3ya-hub.local.postman_environment.json
Dockerfile
compose.yml
```
