## Jam3ya Hub

Rotating savings-circle API built with Express 5, TypeScript, MongoDB,
BullMQ/Redis and Server-Sent Events.

### Local development

```bash
cp .env.example .env
npm ci
npm run dev
```

Run the API and worker with Docker:

```bash
JWT_ACCESS_SECRET="$(openssl rand -base64 32)" docker compose up --build
```

The API listens on `http://localhost:3000`. See
[`docs/http-examples.md`](docs/http-examples.md) for authenticated flows.

### Architecture

- `domain/`: entities, value objects and business rules
- `application/`: use cases and ports
- `presentation/`: HTTP routes, middleware and SSE
- `infrastructure/`: MongoDB, Redis, BullMQ, events and observability

The API and worker are separate processes. MongoDB transactions write business
data, idempotency records and outbox events atomically. The worker relays
outbox events, schedules reminders and handles the dead-letter queue.

### Production notes

Set a strong `JWT_ACCESS_SECRET`, explicit `CORS_ORIGIN`, authenticated Redis,
restricted MongoDB/Redis network access and least-privilege database users.
Run `npm run db:sync-indexes` as a deployment operation when indexes change.
