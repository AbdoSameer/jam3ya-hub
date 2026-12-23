# HTTP examples

The API returns an access token in JSON. Send it only in the `Authorization`
header. The refresh token is set by the server in an `httpOnly` cookie.

## Register and login

```bash
curl -i -c cookies.txt -X POST http://localhost:3000/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"organizer@example.com","password":"correct-horse-battery"}'

curl -i -c cookies.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"organizer@example.com","password":"correct-horse-battery"}'
```

Copy `accessToken` from the login response.

## Refresh and logout

```bash
curl -i -b cookies.txt -c cookies.txt -X POST \
  http://localhost:3000/api/v1/auth/refresh

curl -i -b cookies.txt -X POST \
  http://localhost:3000/api/v1/auth/logout
```

## Circle read and idempotent payment

```bash
curl -i http://localhost:3000/api/v1/circles/CIRCLE_ID \
  -H "Authorization: Bearer ACCESS_TOKEN"

curl -i -X POST http://localhost:3000/api/v1/circles/CIRCLE_ID/payments \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: payment-CYCLE-TURN" \
  -d '{"payerTurnId":"TURN_ID","cycleNumber":1,"amount":15000}'
```

Retrying the last request with the same key and body returns the stored
response without creating another payment. Reusing the key with a different
body returns `422`.

## SSE stream

Use a fetch-based client because the browser `EventSource` API cannot send an
Authorization header:

```bash
curl -N http://localhost:3000/api/v1/circles/CIRCLE_ID/stream \
  -H "Accept: text/event-stream" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

The caller must be a member of the circle. The stream is not a replay store;
refetch circle state after reconnecting.

## DLQ administration

Only a platform admin can inspect or replay dead-letter jobs:

```bash
curl -i http://localhost:3000/api/v1/admin/dead-letters \
  -H "Authorization: Bearer ADMIN_ACCESS_TOKEN"

curl -i -X POST \
  http://localhost:3000/api/v1/admin/dead-letters/DLQ_JOB_ID/replay \
  -H "Authorization: Bearer ADMIN_ACCESS_TOKEN"
```
