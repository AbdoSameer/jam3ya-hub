# Jam3ya Hub — API Testing Context

This document describes the API exactly as implemented in this repository so you can import and run the Postman collection in `postman/` safely against a local environment.

> Actual source layout note: the repo uses `src/presentation/http/routes/`, `src/presentation/http/middlewares/`, `src/presentation/http/realtime/`, and `src/application/dto/` (singular `dto`). There is no `src/presentation/controllers/` directory; request handlers live inline in the route files. This document was derived from those files, `src/app.ts`, `src/server.ts`, `src/worker.ts`, `src/workerContainer.ts`, `src/container.ts`, `src/config/env.ts`, `.env.example`, and the use cases/Zod schemas they call.

---

## 1. Server and runtime configuration

### Runtime shape
- **API process**: `src/server.ts` → `loadEnv()` → `createApiContainer(env)` → connects MongoDB → listens on `env.PORT` (default `3000`). On `SIGTERM`/`SIGINT` it stops accepting connections (10s forced close timeout), closes queues/Redis clients, disconnects MongoDB, then exits.
- **Worker process**: `src/worker.ts` → `loadEnv()` → `createWorkerContainer(env)` → connects MongoDB → starts workers/relay/schedulers. Run it as a separate process from the API.
- **Express app** (`src/app.ts`): disables `x-powered-by`; applies correlation id, HTTP logging, Helmet, CORS with credentials, `express.json({ limit: '100kb' })`, cookie-parser, Redis rate limiting (when a Redis client is provided — the real API container always provides one), then mounts:
  - Health routes at the server root: `/health`, `/ready` (no `/api/v1` prefix)
  - Auth router: `/api/v1/auth`
  - Circle router, payment router, and circle stream router: each mounted at `/api/v1/circles`
  - Admin router: `/api/v1/admin`
  - 404 handler and error handler last.
- **Node version**: `package.json` engines `>=24.14.1 <25`; Docker image runs `node:24.14.1-bookworm-slim`.
- **MongoDB transactions**: `MongoUnitOfWork` uses Mongoose `connection.transaction(...)` with `readConcern: snapshot`, `writeConcern: majority`, and AsyncLocalStorage session propagation. Local MongoDB therefore needs to support transactions (a replica-set deployment, not a standalone mongod).
- **Indexes**: `autoIndex` is enabled when `NODE_ENV !== 'production'`. For production, run `npm run db:sync-indexes`; it syncs indexes for all 9 models (including unique indexes and the 24h TTL index on `idempotency_records.expiresAt`).

### Scripts (`package.json`)
| Script | Command |
|---|---|
| `dev` | `tsx watch --env-file-if-exists=.env src/server.ts` |
| `build` | `tsc -p tsconfig.build.json` |
| `start` | `node --env-file-if-exists=.env dist/server.js` |
| `worker` | `tsx watch --env-file-if-exists=.env src/worker.ts` |
| `worker:start` | `node --env-file-if-exists=.env dist/worker.js` |
| `typecheck` / `lint` / `format` / `test` | `tsc --noEmit` / `eslint .` / `prettier --write .` / `vitest run` |
| `db:sync-indexes` | `tsx --env-file-if-exists=.env src/syncIndexes.ts` |
| `admin:promote` | `tsx --env-file-if-exists=.env src/promoteAdmin.ts` (operator-only CLI; email from first argument or `ADMIN_EMAIL`) |

### Required environment variables (names only; no production secrets)
All variables are read by `src/config/env.ts` through a Zod schema. `.env.example` contains example local values.

| Variable | Required | Default | Rules / notes |
|---|---|---|---|
| `NODE_ENV` | No | `development` | Enum: `development`, `test`, `production`. Production also rejects default/placeholder values for `MONGODB_URI` and `JWT_ACCESS_SECRET`. |
| `PORT` | No | `3000` | Integer 1–65535. The API base URL in Postman is `http://localhost:3000`. |
| `MONGODB_URI` | **Yes** | — | Must match `mongodb://...` or `mongodb+srv://...`. `.env.example` uses `mongodb://127.0.0.1:27017/jam3ya_hub`. |
| `REDIS_URL` | No | `redis://127.0.0.1:6379` | Valid URL with `redis://` or `rediss://` protocol. |
| `JWT_ACCESS_SECRET` | No | `development-only-secret-change-this-32` | Minimum 32 characters. In production, default/placeholder values are rejected. `.env.example` says to replace with a random value of at least 32 characters. Do not commit real secrets. |
| `CORS_ORIGIN` | No | `http://localhost:3000` | Comma-separated list of HTTP(S) origins, each matching `^https?://<no slash/query>`. Requests from disallowed `Origin` headers get `403 FORBIDDEN` `Origin is not allowed by CORS`. `credentials: true`. |
| `TRUST_PROXY` | No | `loopback` | `false` → `false`, `true` → `true`, integer → hop count, otherwise passed as a string/subnet. |

There are no other environment variables parsed by the API/worker `src/config/env.ts` schema (no admin seed credentials, no cookie-domain/secret variables, no queue prefix variable). The operator-only promotion CLI additionally accepts an optional `ADMIN_EMAIL` value when no email argument is passed; it is read directly by `src/promoteAdmin.ts` and is never exposed through HTTP.

### Rate limiting (affects Postman runs)
When Redis is available (always in `createApiContainer`):
- Key: `rl:${request.ip}:${METHOD}:${path without query}`; fixed 60-second window via a Redis Lua `INCR` + first-hit `EXPIRE`.
- Limit: **20 requests/minute** for paths starting with `/api/v1/auth`; **120 requests/minute** for all other paths.
- Exceeded → `429 TOO_MANY_REQUESTS` with `Retry-After: 60` and error envelope `{ code, message, correlationId }`.
- Fail-open vs fail-closed when Redis errors: write methods (`POST`, `PUT`, `PATCH`, `DELETE`) and `/api/v1/auth*` paths return `503 SERVICE_UNAVAILABLE`; reads and `/health` are allowed through. The Postman collection stays below these limits per method+path, but rerunning immediately after hitting the auth limit can return 429.

---

## 2. Authentication and refresh-cookie mechanics

### Access tokens
- JWT signed with HMAC-SHA256 using `JWT_ACCESS_SECRET` (`src/infrastructure/auth/jwt.ts`).
- Claims: `sub` (user id), `role` (`user` | `admin`), `iat`, `exp`, `jti`, `iss: "jam3ya-hub"`, `aud: "jam3ya-hub-api"`.
- Access-token TTL: **15 minutes** (`ACCESS_TOKEN_TTL_SECONDS = 15 * 60`).
- Protected routes accept the token **only** from the `Authorization` header with a `Bearer <token>` value (`^Bearer\s+(\S+)$`, case-insensitive `Bearer`). Query-string tokens and cookies are never accepted for API or SSE access.
- Missing/malformed/invalid/expired token → `401 UNAUTHENTICATED` `{ code: "UNAUTHENTICATED", message: "Authentication is required", correlationId }`.
- `POST /api/v1/auth/login` and `POST /api/v1/auth/refresh` return `{ "accessToken": "..." }` in JSON. The refresh token is never returned in JSON.

### Refresh cookie
Set by `src/presentation/http/routes/authRoutes.ts`:
- Cookie name: **`refresh_token`** (constant `REFRESH_TOKEN_COOKIE`).
- `httpOnly: true`
- `secure`: `true` only when `NODE_ENV === "production"`; local development/test uses non-secure cookies.
- `sameSite: "strict"`
- `path: "/api/v1/auth"` (constant `REFRESH_COOKIE_PATH`)
- `expires`: set to `refreshTokenExpiresAt`, which is **30 days** from issue (`REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000`).
- The cookie value is an opaque random token; only its hash is stored in the `refresh_tokens` collection.
- `POST /api/v1/auth/login` sets the cookie and returns `200 { accessToken }`.
- `POST /api/v1/auth/register` returns `201 { user: { id, email, platformRole } }` with `platformRole` forced to `"user"` (`RegisterUseCase` hardcodes it, the strict Zod body schema rejects a submitted `platformRole` field with `400 BAD_REQUEST` `Request validation failed`, and the Mongoose schema defaults/enums to `user`/`admin`). Registration does **not** set a refresh cookie.

### Refresh-token rotation
- `POST /api/v1/auth/refresh` requires the `refresh_token` cookie (no body, no `Authorization` header needed). If missing → `401 UNAUTHENTICATED` `"Refresh token is missing"`.
- Inside a MongoDB transaction, the current token hash is atomically matched with `{ tokenHash, revokedAt: null, expiresAt: { $gt: now } }` and revoked (`revokedAt = now`), then a new refresh token is created with a fresh 30-day expiry. The response sets a **new** `Set-Cookie: refresh_token=...` with the same attributes and returns `200 { accessToken }`. The access token is signed **after** the transaction commits.
- Replaying an already-rotated, revoked, unknown, or expired refresh token → `401 UNAUTHENTICATED` `"Refresh token is invalid or expired"`, and the server clears the cookie (`refresh_token=;` with `Expires=Thu, 01 Jan 1970 00:00:00 GMT` and the same path/security attributes).
- If the user no longer exists, refresh also returns `401` with the same invalid/expired message.

### Logout
- `POST /api/v1/auth/logout` reads the cookie and, if present, marks the matching unrevoked token as revoked. It always returns **`204 No Content`** and clears the cookie (including when no cookie was sent). Logout does not require a valid access token or refresh token.

### Correlation ids
- `X-Correlation-ID` request header is accepted if it is a valid UUID; otherwise the server generates a UUID.
- The same id is echoed in the `X-Correlation-ID` response header and in error bodies as `correlationId`. Outbox events store the request correlation id (or `"system"` when there is no context).

---

## 3. Complete endpoint inventory

Base URL: `http://localhost:3000` (default `PORT`). API prefix: `/api/v1`. Health routes are at the root. All ids are 24-character MongoDB ObjectId hex strings.

| # | Method | Path | Auth | Idempotency-Key | Request | Success | Notes |
|---|---|---|---|---|---|---|---|
| 1 | `GET` | `/health` | None | No | — | `200 { status: "ok" }` | Always 200 if process is up. |
| 2 | `GET` | `/ready` | None | No | — | `200 { status: "ready", checks: { database: "up" } }` | `503 SERVICE_UNAVAILABLE` `Service is not ready` if Mongo is disconnected. |
| 3 | `POST` | `/api/v1/auth/register` | None | No | Body (strict): `{ email: string, password: string }` | `201 { user: { id, email, platformRole } }` | Email trimmed/lowercased, max 254, simple regex; password 8–200 chars; duplicate email `409 CONFLICT`; invalid email/password `400 BAD_REQUEST`; unknown fields `400 BAD_REQUEST` `Request validation failed`. `platformRole` always `user`. |
| 4 | `POST` | `/api/v1/auth/login` | None (refresh cookie set) | No | Body (strict): `{ email: string, password: string }` | `200 { accessToken }` + `Set-Cookie: refresh_token=...` | Invalid credentials/unknown email/empty password `401 UNAUTHENTICATED` `Invalid email or password`. |
| 5 | `POST` | `/api/v1/auth/refresh` | `refresh_token` cookie | No | No body | `200 { accessToken }` + rotated `Set-Cookie` | See rotation rules above; `401` if missing/invalid/reused; clears cookie on 401. |
| 6 | `POST` | `/api/v1/auth/logout` | Optional `refresh_token` cookie | No | No body | `204` (empty) + cleared cookie | Idempotent; succeeds without cookie. |
| 7 | `POST` | `/api/v1/circles` | Bearer (any user) | No | Body (strict): `{ name: string, contributionAmount: number, frequency: "weekly" \| "monthly", startDate: string \| Date, reminderSettings?: { enabled: boolean, daysBeforeDue: int 0..30 } }` | `201 { circle, membership }` | Creator becomes `organizer`; circle starts `draft`, `currentCycle: 0`; default reminderSettings `{ enabled: false, daysBeforeDue: 0 }`. Name trimmed 1–100; contribution is positive safe integer piasters; invalid date `400`. |
| 8 | `GET` | `/api/v1/circles/:circleId` | Bearer + member | No | — | `200 { circle, memberships, turns }` | Non-member or unknown circle → `404 NOT_FOUND` `Circle not found`. |
| 9 | `PATCH` | `/api/v1/circles/:circleId` | Bearer + organizer | No | Body (strict, partial): same fields optional; at least one required | `200 { circle }` | Draft only (`409` otherwise); no fields `400 At least one circle field must be provided`; non-organizer member `403`; non-member `404`. |
| 10 | `POST` | `/api/v1/circles/:circleId/members` | Bearer + organizer | No | Body (strict): `{ userId: 24-hex string }` | `201 { membership }` | Draft only (`409`); user must exist (`404 User not found`); duplicate membership `409`. New membership role `member`. |
| 11 | `PUT` | `/api/v1/circles/:circleId/turns` | Bearer + organizer | No | Body (strict): `{ membershipIds: string[] }` (each 24-hex) | `200 { turns }` | Draft only (`409`); every id must be a membership of this circle (`422`); replaces all turns; position defines `turnOrder` 1..N; duplicates allowed (one turn per share). |
| 12 | `POST` | `/api/v1/circles/:circleId/activate` | Bearer + organizer | No | No body | `200 { circle }` | Draft only (`409`); needs ≥1 turn (`422`); turn orders must be contiguous 1..N (`422`); sets `status: active`, `currentCycle: 1`; writes outbox `circle.activated`. |
| 13 | `GET` | `/api/v1/circles/:circleId/current-turn` | Bearer + member | No | — | `200 { circleId, cycleNumber, totalCycles, dueDate, turn, membership }` | Circle must be active (`409 Circle is not active`); dueDate computed in `Africa/Cairo` (see schedule section). |
| 14 | `GET` | `/api/v1/circles/:circleId/payments` | Bearer + member | No | Query: optional `cycleNumber` positive integer | `200 { payments }` | Payments sorted by cycle then `recordedAt`; includes confirmed and voided; non-digit/0/negative `cycleNumber` → `400 cycleNumber query must be a positive integer`. |
| 15 | `GET` | `/api/v1/circles/:circleId/payouts` | Bearer + member | No | — | `200 { payouts }` | Payouts sorted by `cycleNumber`. |
| 16 | `GET` | `/api/v1/circles/:circleId/stream` | Bearer + member | No | Header `Accept: text/event-stream` recommended | `200 text/event-stream` | SSE; auth/membership checked before headers (non-member `404` JSON); query tokens rejected; max 5 concurrent streams per user (`429`); heartbeat comment every 15s; membership re-check every 30s; token expiry closes stream. |
| 17 | `POST` | `/api/v1/circles/:circleId/payments` | Bearer + organizer | **Required** | Body (strict): `{ payerTurnId: string.min(1), cycleNumber: int > 0, amount: int > 0 }` | `201 { payment }` | Active circle only (`409`); cycle must equal `circle.currentCycle` (`422`); payer turn must belong to circle (`404 Turn not found`); amount must equal `contributionAmount` (`422`); duplicate confirmed payment for turn+cycle `409`; writes outbox `payment.recorded`. |
| 18 | `POST` | `/api/v1/circles/:circleId/payments/:paymentId/void` | Bearer + organizer | **Required** | Body (strict): `{ reason: string.min(1).max(500) }` | `200 { payment }` | Active circle only (`409`); reason trimmed (whitespace-only `400`); payment in this circle (`404`); already voided `409`; must be current cycle (`409 Payments from a closed cycle cannot be voided`); cannot void once payout exists for that cycle (`409`); writes outbox `payment.voided`. |
| 19 | `POST` | `/api/v1/circles/:circleId/payouts` | Bearer + organizer | **Required** | No body | `201 { payout }` | Active circle only (`409`); one payout per cycle (`409`); recipient = turn with `turnOrder === currentCycle`; amount = `contributionAmount × number of turns`; writes outbox `payout.recorded`. |
| 20 | `POST` | `/api/v1/circles/:circleId/close-cycle` | Bearer + organizer | **Required** | No body | `200 { closedCycleNumber, circle }` | Active circle only (`409`); every turn must have a confirmed payment in the current cycle (`422`); payout for current cycle must exist (`422`); if current cycle >= number of turns → `status: "completed"` and `currentCycle` stays; otherwise `status: "active"` and `currentCycle + 1`; writes outbox `cycle.closed`. |
| 21 | `GET` | `/api/v1/admin/dead-letters` | Bearer + platformRole `admin` | No | — | `200 { deadLetters: [...] }` | Non-admin platform user → `403`; anonymous → `401`. |
| 22 | `POST` | `/api/v1/admin/dead-letters/:dlqJobId/replay` | Bearer + platformRole `admin` | No | No body | `200 { replayed, alreadyReplayed, dlqJobId, replayJobId }` | `dlqJobId` must be 1–300 chars (`400` otherwise); unknown id `404 Dead letter job not found`; replay is idempotent (second call returns `replayed: false, alreadyReplayed: true`). |

### Authorization and isolation rules
- `requireMember` hides circles from non-members with **`404 NOT_FOUND` `Circle not found`** on every circle-scoped route (reads, mutations, idempotent writes, and the SSE stream) so circle ids cannot be enumerated.
- A member who is not the organizer gets **`403 FORBIDDEN` `Only the circle organizer can perform this action`** on organizer-only actions: `PATCH /circles/:circleId`, add member, assign turns, activate, record payment, void payment, record payout, close cycle.
- Platform admin is required only for `/api/v1/admin/*`; a `user` role gets `403`. Platform role does not bypass circle membership.
- **There is no public endpoint to promote a user to `admin`.** Operators use the non-HTTP CLI `npm run admin:promote -- <email>` (or `ADMIN_EMAIL`), then log in again because the JWT embeds the role at login/refresh time.

### Error envelope and status codes
Every error response has:
```json
{ "code": "...", "message": "...", "correlationId": "uuid" }
```
Observed codes/statuses:
- `400` `BAD_REQUEST` (route validation, business input, query/id validation), `400` `VALIDATION_ERROR` (ZodError/Mongoose ValidationError not caught by route middleware), `400` `INVALID_INPUT` (Mongoose CastError), `400` `INVALID_JSON` (malformed JSON body).
- `401` `UNAUTHENTICATED` (missing/invalid bearer token or refresh failure).
- `403` `FORBIDDEN` (CORS origin denied, non-organizer member, non-admin on admin routes).
- `404` `NOT_FOUND` (unknown route `Route not found`, hidden circle, missing payment/turn/user/dead-letter job).
- `409` `CONFLICT` (duplicate email/membership/payment/payout, invalid state transition, in-flight idempotency lock, Mongo duplicate key).
- `413` `PAYLOAD_TOO_LARGE` (JSON body over 100kb).
- `422` `UNPROCESSABLE_ENTITY` (idempotency key reuse with different body, business rule failures such as amount mismatch, not current cycle, close-cycle preconditions, invalid turn membership).
- `429` `TOO_MANY_REQUESTS` (rate limit, or more than 5 concurrent SSE streams per user).
- `500` `INTERNAL_ERROR` (unexpected errors).
- `503` `SERVICE_UNAVAILABLE` (not ready, idempotency lock store unavailable, realtime subscription unavailable, rate-limit store failure on fail-closed route).

---

## 4. Idempotency rules (exact behavior)

- Required header name: **`Idempotency-Key`** (Express reads `request.header('idempotency-key')`).
- Required on exactly these four routes:
  1. `POST /api/v1/circles/:circleId/payments`
  2. `POST /api/v1/circles/:circleId/payments/:paymentId/void`
  3. `POST /api/v1/circles/:circleId/payouts`
  4. `POST /api/v1/circles/:circleId/close-cycle`
- Header validation: pattern `^[\x21-\x7e]{1,200}$` — 1 to 200 visible ASCII characters, no spaces. Missing → `400 BAD_REQUEST` `Idempotency-Key header is required`; invalid format → `400 BAD_REQUEST` `Idempotency-Key must be 1 to 200 visible ASCII characters without spaces`.
- Order of middleware on those routes: `authGuard` (router-level) → `validateBody` (where a body exists) → `requireIdempotency` → use case. So missing auth is 401, invalid body is 400, then idempotency checks occur.
- Request hash: SHA-256 of canonical JSON (`canonicalJson`): object keys sorted recursively, `undefined` object properties omitted, arrays keep order. Reordered object keys produce the same hash; different array order or different values produce a different hash.
- Scope: `userId` (from JWT `sub`) + route string `${METHOD} ${originalUrlWithoutQuery}` + raw key. The route includes the actual circle/payment ids in the path. Query string is excluded.
- In-flight lock: Redis key `` `idem:lock:${userId}:${route}:${rawKey}` ``, acquired with `SET NX PX 30000` (30s TTL) and a random token; released on response `finish`/`close` via compare-and-delete Lua; compare-and-delete avoids deleting another request's lock. If the lock is already held → `409 CONFLICT` `A request with this Idempotency-Key is already in progress`. If Redis lock store errors → `503 SERVICE_UNAVAILABLE` `Idempotency lock store is unavailable`.
- Stored record: `idempotency_records` collection, unique on `{ userId, route, key }`, fields `requestHash`, `response: { statusCode, body }`, `expiresAt` = now + **24 hours** with TTL index on `expiresAt`. Saved in the **same MongoDB transaction** as business writes and outbox events.
- **Replay**: same `userId` + same route + same key + same canonical body hash while record is not expired → returns the stored `body` without re-running the use case, creating no duplicate payment/outbox event. The HTTP status is the fixed route status (`201` for record payment/payout, `200` for void/close-cycle), matching the original response status in the route handlers.
- **Conflict**: same key + different body hash → `422 UNPROCESSABLE_ENTITY` `Idempotency-Key was reused with a different request`, with no business writes. (This is the actual code status; not 409.)
- **Failure**: if the use case throws, the transaction does not commit, no idempotency record is saved, and the lock is released on response finish/close so the same key can be retried.
- Edge case: the stored-response lookup happens inside `runWrite`; routes set status codes explicitly rather than reading `statusCode` from the stored response.

---

## 5. Outbox events, BullMQ queues, and worker verification

### Domain events written to the outbox

The five event types are defined in `src/application/events.ts`. Each write use case appends the outbox row inside the same MongoDB transaction as the business write (and, for the four idempotent routes, the `idempotency_records` row).

| Event `type` | Written by | `payload` shape |
|---|---|---|
| `circle.activated` | `POST /api/v1/circles/:circleId/activate` | `{ circleId, currentCycle: 1 }` |
| `payment.recorded` | `POST /api/v1/circles/:circleId/payments` | `{ circleId, payment: PaymentDto }` |
| `payment.voided` | `POST /api/v1/circles/:circleId/payments/:paymentId/void` | `{ circleId, payment: PaymentDto }` |
| `payout.recorded` | `POST /api/v1/circles/:circleId/payouts` | `{ circleId, payout: PayoutDto }` |
| `cycle.closed` | `POST /api/v1/circles/:circleId/close-cycle` | `{ circleId, closedCycleNumber, status: "active" \| "completed", currentCycle }` |

Documents live in the `outbox_events` collection with fields:
`eventId` (UUID), `type`, `payload`, `correlationId` (request `X-Correlation-ID`, or `"system"` when unavailable), `claimedAt` (initially `null`), and `publishedAt` (initially `null`). Indexes: unique `eventId`; pending index on `{ publishedAt, claimedAt }`.

Because idempotent replays return the stored response without re-running the use case, a replay creates **no** additional payment/payout/outbox row. A failed write rolls back the whole transaction, so no outbox event is written either.

### Outbox relay → BullMQ → Redis Pub/Sub

The worker process (`src/worker.ts` → `createWorkerContainer` in `src/workerContainer.ts`) runs `OutboxRelay` every **1,000 ms** (`DEFAULT_OUTBOX_RELAY_INTERVAL_MS`). Each tick:

1. Claims pending outbox rows (`publishedAt: null`, and `claimedAt` is `null` or older than 30,000 ms) in `_id` order, up to **100** per tick.
2. Enqueues a BullMQ job in queue **`domain-events`**:
   - job name: **`deliver-domain-event`**
   - job id: **`event-<eventId>`**
   - data: `{ eventId, type, payload, correlationId }`
   - options: `attempts: 5`, exponential backoff starting at `60_000 ms` with `jitter: 0.2`, `removeOnComplete: { count: 1000 }`, `removeOnFail: false`.
3. Publishes the JSON envelope `{ eventId, type, payload, correlationId }` to Redis Pub/Sub channel **`jam3ya:circle:<circleId>`** (also feeds SSE streams).
4. Marks the outbox row with `publishedAt`.

If any step in a tick fails, the relay logs `Failed to relay outbox event` and stops that tick. Delivery is at least once; consumers deduplicate using `eventId`.

The event worker (`src/infrastructure/queue/eventWorker.ts`) consumes `domain-events` with concurrency 5. It has no external side effect in this scope: it logs **`Domain event delivered`** with `{ eventId, type, correlationId }` and completes the job with `{ delivered: true }`.

The BullMQ queues are:
- **`domain-events`** — job `deliver-domain-event`
- **`payment-reminders`** — jobs `plan-cycle-reminders` and `send-payment-reminder`
- **`dead-letter`** — failed jobs copied from the two source queues

### Verifying the outbox and worker locally

1. Start MongoDB and Redis, start the API (`npm run dev`) and, in a second terminal, the worker (`npm run worker`).
2. Run the collection folders through **Cycles** (or postman flow). The happy path produces **8** outbox events in this order:
   `circle.activated`, `payment.recorded` (turn 1), `payment.recorded` (turn 2), `payment.voided` (turn 2), `payment.recorded` (turn 2 replacement), `payment.recorded` (turn 3), `payout.recorded`, `cycle.closed`.
3. Inspect MongoDB:
   ```bash
   mongosh "mongodb://127.0.0.1:27017/jam3ya_hub" --eval '
     db.outbox_events.find({}, {
       _id: 0, eventId: 1, type: 1, payload: 1, correlationId: 1, claimedAt: 1, publishedAt: 1
     }).sort({ _id: 1 }).toArray()
   '
   ```
   With the worker running, `publishedAt` should become non-null within about 1–2 seconds of each write.
4. Check worker JSON logs for one `Domain event delivered` entry per `eventId` (fields include `service: "jam3ya-hub"`, `eventId`, `type`, `correlationId`).
5. To verify correlation IDs, send a valid UUID in `X-Correlation-ID` on an action such as Activate Circle. The response header, error bodies, the outbox row's `correlationId`, and the worker's `Domain event delivered` log should all carry that UUID. If the header is absent or not a UUID, the server generates one.
6. Optional live Pub/Sub check:
   ```bash
   redis-cli SUBSCRIBE "jam3ya:circle:<circleId>"
   ```
   Trigger a circle action while subscribed; you should receive the same `{ eventId, type, payload, correlationId }` JSON used by SSE. With the supplied `compose.yml`, use `docker compose exec redis redis-cli ...` because Redis is not published to the host.

SSE frames map the Pub/Sub envelope to standard SSE text: `id: <eventId>`, `event: <type>`, and `data: <raw JSON envelope>`. A newly opened stream first receives `: connected`, then a `: heartbeat` comment every 15 seconds. It emits `event: close` with `data: {"reason":"token_expired"}` when the access token expires, or `{"reason":"membership_removed"}` if the membership check (every 30 seconds) finds the user is no longer a member. Streams do not replay old events; clients should refetch state after reconnecting. A user may hold at most 5 concurrent streams; the 6th gets `429 TOO_MANY_REQUESTS` `Too many concurrent streams for this user`.

---

## 6. Reminder scheduling and `Africa/Cairo`

### Cycle dates (`src/domain/services/schedule.ts`)

- Timezone constant: **`Africa/Cairo`**.
- Cycle 1's due date is exactly the stored `startDate` instant.
- For later cycles, the due date preserves the **Cairo wall-clock time** of `startDate`:
  - `weekly`: add 7 calendar days per cycle step.
  - `monthly`: advance calendar months and clamp the day to the last day of a shorter month (for example, Jan 31 → Feb 28/29).
  - The resulting Cairo wall-clock time is converted back to UTC, accounting for Egypt's DST offsets. Nonexistent spring-forward times land after the gap; ambiguous fall-back times resolve to the standard-time occurrence.
- `cairoDateKey(instant)` returns the `YYYY-MM-DD` date in `Africa/Cairo`.
- The reminder date is `daysBeforeDue` **Cairo calendar days** before the due date. It is compared with today's Cairo date, not with a UTC date or an exact timestamp.

### Scheduler and jobs

- On worker start and every **30,000 ms** (`Reminder scheduler sync`), `ReminderScheduler.sync()` finds active circles with `reminderSettings.enabled = true`.
- For each such circle it calls BullMQ `upsertJobScheduler` with:
  - scheduler id: **`reminder-scheduler-<circleId>`**
  - cron pattern: **`0 9 * * *`**
  - timezone: **`Africa/Cairo`** (so it fires at 09:00 Cairo time)
  - job name: **`plan-cycle-reminders`**
  - data: `{ circleId, correlationId: "system" }`
  - the shared job options (5 attempts, exponential backoff 60 s, jitter 0.2).
- It removes stale schedulers with the `reminder-scheduler-` prefix when a circle is completed, no longer active, or has reminders disabled. It logs **`Reminder schedulers synced`** with `{ upserted, removed }` only when at least one scheduler was upserted or removed.
- At 09:00 Cairo time, the plan job runs `PlanCycleRemindersUseCase`:
  1. Refetches the circle and verifies it is active with reminders enabled.
  2. Checks whether today's Cairo date equals the reminder date for the circle's **current cycle**. If not, it schedules nothing.
  3. For each turn in the circle that does **not** already have a confirmed payment for the current cycle, enqueues a job on queue **`payment-reminders`**:
     - job name: **`send-payment-reminder`**
     - job id: **`reminder-<circleId>-<cycleNumber>-<turnId>-<dateKey>`**
     - data: `{ circleId, cycleNumber, turnId, dateKey, correlationId }`
     - shared retry options.
- The reminder worker consumes `payment-reminders` (concurrency 5). For `send-payment-reminder`, `SendPaymentReminderUseCase` rechecks the circle, current cycle, turn, confirmed payment, and membership at run time. If still eligible, it calls `LogNotificationAdapter`, which logs **`Payment reminder sent`** with `{ circleId, circleName, cycleNumber, dueDate (ISO), turnId, membershipId, userId }`. No real email/SMS is sent; the log adapter is the current notification implementation. Skips return reasons such as `circle_not_eligible`, `cycle_changed`, `already_paid`, `turn_not_found`, or `membership_missing`.

### Verifying reminders locally

1. Start API + worker with Mongo and Redis.
2. Create a circle with reminders enabled. For a quick eligibility check on the current Cairo day, use e.g. `reminderSettings: { "enabled": true, "daysBeforeDue": 0 }` and a `startDate` equal to the current instant (`new Date().toISOString()`); with `currentCycle = 1`, the due date is `startDate` and the reminder Cairo date is today. Add at least one member/turn and activate the circle, leaving that turn unpaid.
3. Within 30 seconds the worker logs `Reminder schedulers synced` and upserts `reminder-scheduler-<circleId>`. Inspect schedulers with:
   ```bash
   node -e "const { Queue } = require('bullmq'); (async () => { const q = new Queue('payment-reminders', { connection: { host: '127.0.0.1', port: 6379 } }); console.log(await q.getJobSchedulers(0, -1, true)); await q.close(); })();"
   ```
   Expected fields include id/key `reminder-scheduler-<circleId>`, pattern `0 9 * * *`, and timezone `Africa/Cairo`.
4. To verify immediately without waiting for 09:00 Cairo time, enqueue a one-off plan job for that circle (this is a manual verification shortcut, not an API route):
   ```bash
   node -e "const { Queue } = require('bullmq'); (async () => { const q = new Queue('payment-reminders', { connection: { host: '127.0.0.1', port: 6379 } }); await q.add('plan-cycle-reminders', { circleId: '<CIRCLE_ID>', correlationId: 'manual-reminder-check' }); await q.close(); })();"
   ```
5. Watch the worker output for `Payment reminder sent` for each unpaid turn. Pay a turn and trigger the plan job again: that turn should not produce another reminder. The per-share job also rechecks payment at execution time.

---

## 7. Dead-letter queue and admin verification

### Failure capture and DLQ shape

- Both BullMQ workers (`domain-events` and `payment-reminders`) wire a `failed` listener through `DeadLetterService` (`src/infrastructure/queue/deadLetter.ts`).
- When a job reaches the `failed` state, the service copies it to queue **`dead-letter`** with deterministic job id **`dlq-<originalQueue>-<originalJobId with ':' replaced by '-'>`**. It stores:
  ```json
  {
    "originalQueue": "domain-events | payment-reminders",
    "originalJobId": "...",
    "originalName": "...",
    "data": {},
    "attemptsMade": 5,
    "failedReason": "...",
    "failedAt": "ISO timestamp",
    "replayedAt": null
  }
  ```
- The copy is created only if that DLQ id does not already exist; the failed source job is then removed. A periodic sweep every 30,000 ms (`Dead letter sweep`) copies any final failed jobs still left in the source queues, covering crashes or transient copy failures.
- Default retry policy: 5 attempts with exponential backoff starting at 60 seconds and jitter 0.2; failed jobs are retained in the source queue (`removeOnFail: false`) until copied, and completed jobs are capped at the last 1,000.

### Admin API

- `GET /api/v1/admin/dead-letters` lists jobs in `dead-letter` currently in `waiting`, `delayed`, or `prioritized` state. Each entry has `{ id, name, originalQueue, originalJobId, data, attemptsMade, failedReason, failedAt, replayedAt }`.
- `POST /api/v1/admin/dead-letters/:dlqJobId/replay`:
  - `dlqJobId` must be 1–300 characters, otherwise `400 BAD_REQUEST` `A valid dead letter job id is required`.
  - Unknown id → `404 NOT_FOUND` `Dead letter job not found`.
  - Maps `originalQueue` back to `domain-events` or `payment-reminders`. If the original queue is not configured → `500 INTERNAL_ERROR` `Original queue is not configured for replay`.
  - Re-enqueues the original job name and data with job id **`replay-<dlqJobId>`** and the standard retry options.
  - Marks `replayedAt` on the DLQ job data. Repeated replay is idempotent: it does not add a second job and returns `alreadyReplayed: true`.
  - Success response: `200 { replayed, alreadyReplayed, dlqJobId, replayJobId }`. First call: `replayed: true, alreadyReplayed: false`; later calls: `replayed: false, alreadyReplayed: true` (unless the replay job was removed and `replayedAt` was not set, in which case the code re-adds only if both are absent).
- Both routes require a valid Bearer token and `platformRole: "admin"`; a normal user gets `403 FORBIDDEN` `Only a platform admin can inspect the dead letter queue`.

### Promoting the dummy admin account

There is no public endpoint that accepts or changes `platformRole`. Register the account first (collection request **Register Admin Candidate**), then promote the existing account with the operator-only CLI (it reads the same `MONGODB_URI`/`.env` as the API, never creates users, and is not wired into any HTTP route):

```bash
npm run admin:promote -- admin@jam3ya.local
# or: ADMIN_EMAIL=admin@jam3ya.local npm run admin:promote
# PowerShell: $env:ADMIN_EMAIL = "admin@jam3ya.local"; npm run admin:promote
```

The CLI resolves `src/promoteAdmin.ts` → `PromoteAdminUseCase`, normalizes the email, requires the user to already exist (`404 User not found` / non-zero exit otherwise), updates only `platformRole` to `"admin"` (idempotent if already admin), and logs `userId`, `email`, `platformRole`, `changed`, and the target MongoDB `database` name (never the URI or password hash). You can also verify the target DB/collection directly:

```bash
mongosh "mongodb://127.0.0.1:27017/jam3ya_hub" --eval '
  db.users.findOne({ email: "admin@jam3ya.local" }, { email: 1, platformRole: 1 })
'
```

Then log in again (collection request **Login Admin**) because the JWT embeds the platform role at login time; refresh tokens also read the current role from the DB and issue a new JWT with it. Tokens issued before promotion keep their old `role: "user"` claim until they expire or are reissued. For unattended Collection Runner runs, perform registration + promotion before the full run; the collection's register request accepts either `201` (first creation) or `409` (already exists).

### Seeding a DLQ job for the replay endpoint

If no job has failed naturally, seed one waiting job in the `dead-letter` queue using the exact data shape above:

```bash
node -e "const { Queue } = require('bullmq'); (async () => {
  const q = new Queue('dead-letter', { connection: { host: '127.0.0.1', port: 6379 } });
  await q.add('deliver-domain-event', {
    originalQueue: 'domain-events',
    originalJobId: 'seed-job-1',
    originalName: 'deliver-domain-event',
    data: { eventId: 'seed-event', type: 'circle.activated', payload: { circleId: 'seed', currentCycle: 1 }, correlationId: 'seed' },
    attemptsMade: 5,
    failedReason: 'Seeded failure',
    failedAt: new Date().toISOString(),
    replayedAt: null
  }, { jobId: 'dlq-domain-events-seed-job-1', removeOnComplete: false, removeOnFail: false });
  await q.close();
})();"
```

Run **List Dead Letters**; the collection captures the first `deadLetters[0].id` into `{{dlqJobId}}`. Run **Replay Dead Letter**: it returns `200` with `replayed: true`, `alreadyReplayed: false`, `dlqJobId`, and `replayJobId: "replay-<dlqJobId>"`. Calling replay a second time returns `replayed: false`, `alreadyReplayed: true`. If no DLQ jobs exist, List sets a sentinel id and Replay correctly receives `404 NOT_FOUND` `Dead letter job not found`; the collection test accepts either branch.

---

## 8. Importing and running the Postman collection

### Prerequisites

1. **Node.js 24.x** matching `>=24.14.1 <25`.
2. **MongoDB** reachable at `MONGODB_URI` with **transactions support**. `MongoUnitOfWork` uses snapshot/majority transactions, so a replica-set deployment is required. Note: the supplied `compose.yml` starts a single `mongo:8.0` process without replica-set flags; if you use it directly for local testing, either configure it as a single-node replica set or point `MONGODB_URI` at a replica-set MongoDB. Redis 7.x matching `REDIS_URL`.
3. From the repo root:
   ```bash
   cp .env.example .env
   npm ci
   npm run db:sync-indexes   # optional in development (autoIndex is on), recommended for parity
   npm run dev               # terminal 1: API on http://localhost:3000
   npm run worker            # terminal 2: relay, workers, schedulers, DLQ sweep
   ```
   Alternatively use Docker: `JWT_ACCESS_SECRET="$(openssl rand -base64 32)" docker compose up --build` (API + worker + Mongo + Redis; host port 3000 published).
4. Confirm `GET http://localhost:3000/health` returns `{"status":"ok"}` and `GET http://localhost:3000/ready` returns `{"status":"ready","checks":{"database":"up"}}`.
5. Use a **fresh database** for a full collection run. The email addresses and idempotency keys are fixed for repeatability; rerunning against the same database will hit duplicate-email/membership/payment conflicts. Either drop the local database or change `*Email` and `*Key` variables for a new run.

### Import and configure

1. In Postman choose **Import** and import:
   - `postman/jam3ya-hub.postman_collection.json`
   - `postman/jam3ya-hub.local.postman_environment.json`
2. Select the **Jam3ya Hub Local** environment in the top-right selector.
3. Confirm `baseUrl` is `http://localhost:3000` (change it in the environment if your `PORT` differs). Health routes use `{{baseUrl}}/health` and `{{baseUrl}}/ready`; all API routes include `/api/v1` explicitly in the request path.
4. The environment starts with empty placeholders for tokens, IDs, and dynamic values. Tests populate collection variables; a **collection-level pre-request script** mirrors only those dynamic variables into the active environment before each request because Postman resolves environment values before collection values. Static settings (`baseUrl`, emails, dummy password, idempotency keys) remain controlled by the environment/collection definitions.
5. Refresh cookies are sent as an explicit `Cookie: refresh_token={{...}}` header, using values captured from `Set-Cookie`. If Postman's cookie jar also injects cookies for `localhost`, clear the cookie jar or disable automatic cookie sending for deterministic rotation tests.

### Recommended run order and special cases

The collection contains **9 folders / 53 requests** in this order:

1. **Health** — liveness/readiness.
2. **Auth** — registers four fake users, logs in each, performs refresh rotation, proves rotated-out token reuse returns `401` and clears the cookie, tests missing-cookie refresh, and logs the outsider out.
3. **Circles** — creates a draft circle, reads/updates it, adds Member A and Member B, assigns 3 turns (A, B, A; one turn per share), activates, and reads the current turn.
4. **Payments** — records payments with `Idempotency-Key`, replays the same key + same body (`201` stored response), proves same key + different body → `422`, voids a payment, records a replacement, records the third share, and lists cycle payments.
5. **Payouts** — records the cycle 1 payout (`15000 × 3 = 45000` piasters) and lists payouts.
6. **Cycles** — closes cycle 1 and replays the close request to show identical stored response with `currentCycle` still 2.
7. **Admin (Dead Letters)** — register admin candidate, promote via `npm run admin:promote -- admin@jam3ya.local`, login admin, list, replay.
8. **Negative & Security** — unauthenticated `401`, duplicate registration `409`, strict-schema `platformRole` rejection `400`, wrong password `401`, non-member circle read `404`, non-member idempotent write `404`, non-member SSE `404` JSON, organizer-only `403`, missing `Idempotency-Key` `400`, invalid frequency `400`, invalid `cycleNumber` query `400`, payment amount mismatch `422`, normal user admin `403`.
9. **Realtime (SSE)** — long-lived stream request. Because Postman normally waits for the connection to end, run this folder **last and separately** (or cancel the request after checking headers); it otherwise waits for token expiry (`event: close`, reason `token_expired`, at most the 15-minute access-token TTL) or membership removal. Prefer:
   ```bash
   curl -N "http://localhost:3000/api/v1/circles/<CIRCLE_ID>/stream" \
     -H "Accept: text/event-stream" \
     -H "Authorization: Bearer <ACCESS_TOKEN>"
   ```
   The collection's SSE test asserts `200` and `Content-Type: text/event-stream`; `Authorization` must be a Bearer header (query-string tokens are rejected).

For the admin folder, run **Register Admin Candidate** once, promote `admin@jam3ya.local` with `npm run admin:promote -- admin@jam3ya.local`, then run **Login Admin** and the dead-letter requests. You can then run the whole collection on a fresh database after pre-creating/promoting the admin (the register request will return `409`, which its test accepts).

### What the test scripts capture and assert

- Auth: stores `accessToken`/`organizerAccessToken`, per-user tokens, refresh cookies, and user IDs; asserts status codes, error envelopes, and cookie flags/rotation.
- Circles/Payments/Payouts/Cycles: captures `circleId`, membership IDs, `turn1Id`–`turn3Id`, `paymentId`, `paymentToVoidId`, `paymentId2`, `paymentId3`, `payoutId`, and a serialized close-cycle response for replay comparison.
- Admin: captures `adminAccessToken`, `dlqJobId`, and `replayJobId`.
- Every request has status assertions; error cases also assert the exact `{ code, message, correlationId }` envelope.

All users use `@jam3ya.local` addresses and the dummy password `TestPassword123!`. No real credentials or secrets are included.

