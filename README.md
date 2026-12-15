# msys_schools_collection_web_application

School fees collection for agents: sign in with a school's client ID, then deposit
into the school's account by Mobile Money (MTN, Telecel, AT) or cash.

React + TypeScript + Vite, no other runtime dependencies.

## Run

```bash
npm install
npm run dev
```

The API lives at `https://app.msysconsultgh.com`. In dev, `/v1/*` and `/agent/*` are proxied
there by Vite (no CORS needed); a production build calls it directly, so either host the app on
that origin or allow the app's origin in the API's CORS settings. Override with `.env`
(see `.env.example`).

- `npm run typecheck` - TypeScript check
- `npm run build` - typecheck + production build
- `VITE_MOCK_API=true npm run dev` - try the UI without a backend (a DEMO badge is shown)

## API mapping

Endpoints, request bodies and mappings are all in `src/lib/api.ts`; DTO types in `src/lib/types.ts`.

| Call | Method and endpoint | Body |
| --- | --- | --- |
| Login | `POST /v1/auth/user/login` | `Username`, `Password`, `ClientId` |
| User details | `POST /v1/agent/api/get-user-details` | none (access token) |
| Register | `POST /v1/auth/register-user` | `RequestId`, `ClientId` (number), `Name`, `Email`, `Gender`, `MobileNumber`, `Password`, `Dob`, `Username`, `Role` |
| Refresh token | `POST /v1/auth/refresh-user-access-token` | `token` (the refresh token) |
| Name inquiry | `POST /v1/api/name-inquiry` | `MobileNumber`, `ClientId` |
| Deposit | `POST /v1/agent/api/deposit` | `customerName`, `customerNumber`, `amount`, `destination`, `source`, `payment_method`, `client_id` |
| Transactions | `POST /v1/agent/api/get-agent-transactions` | `AgentCode`, `FromDate`, `ToDate` |

Authenticated calls send `Authorization: <TokenType> <AccessToken>`. On an HTTP 401 the access token is
refreshed once and the request replayed; if the refresh fails the agent is signed out. A body with
`Success: false` / `StatusCode: false` is treated as an error and its message shown.

Assumptions to confirm against the backend:

- User details is a `POST /v1/agent/api/get-user-details` with no body.
- `AgentCode` = the user's `Username`; `FromDate` / `ToDate` are `YYYY-MM-DD`.
- `MobileNumber` is sent as typed (`0241234567`).
- Deposit `destination` = the payer's number entered in the form (the agent's own phone for cash); `customerNumber` = the agent's `PhoneNumber` from the user details; `source` = telco code (`MTN` / `TELECEL` / `AT`) for MoMo or `CASH`; `payment_method` = `MOMO` or `CASH`.
- Transaction `Status` text containing success/complete/approved/paid counts as successful, fail/declined/reversed/rejected as failed, anything else as pending. Only successful ones count towards "Collected today".
- Register: `Role` = `AGENT`, `Gender` = `Male` / `Female`, `Dob` = `YYYY-MM-DD`, `RequestId` = a generated UUID, `ClientId` = the numeric client ID typed in the form.
- An expired access token is signalled by HTTP 401.

## Request tracing and logging

Every call to the backend carries three headers, added in one place (`src/lib/http.ts`):

| Header | ID | Sent by |
| --- | --- | --- |
| `X-Session-Id` | tab session; browser tab only, never cookies or localStorage | `src/lib/session.ts` |
| `X-Trace-Id` | one user action, shared by all its calls and retries | `src/lib/trace.ts` |
| `X-Request-Id` | one HTTP attempt; new on every retry | `src/lib/http.ts` |

Only origins in the allowlist receive them: `VITE_TRACE_ALLOWED_ORIGINS` (comma-separated), defaulting to
the API origin, or same-origin when `VITE_API_BASE_URL` is empty. URLs are compared as parsed
scheme+host+port, never by prefix. `VITE_TRACING_ENABLED=false` turns header injection off for a build.
These IDs are logging labels only and are never used for authorisation.

Started with `src/lib/session.ts`: the session ID is created on first use, rotated after a successful
login and on logout, and rotated lazily after 30 minutes without activity (clicks, keys, scroll,
tab focus and every API call count). A refresh keeps it; each tab has its own.

### Using `withTrace` in new code

```ts
import { withTrace } from './lib/trace'

await withTrace('pay', async (trace) => {
  const name = await nameInquiry(number, session, { trace })
  return deposit({ ...input, customerName: name }, session, { trace })
})
```

Every API function takes an optional `{ trace }` last argument. Calls inside one `withTrace` share its
trace ID (and a 401 refresh-retry keeps it while getting a new request ID). Calls without it still work:
each gets its own trace, and calls made in the same tick share one.

### Logs, errors and reporting

- `src/lib/logger.ts`: level-filtered structured lines (verbose in dev, warn/error only in production),
  secrets and PII redacted, last 200 lines kept in memory (`recentLogs()`) for a future "Report a problem".
- Each request logs `request_start`, `response_headers` and `request_end` with method, normalised path
  (IDs replaced by `:param`, no query values, no bodies), the three IDs, duration, status and `outcome`
  (`success` / `http_error` / `network_error` / `timeout` / `aborted`). A request still waiting after 30 s
  logs a `slow_request` warning; nothing is aborted.
- `ApiError` carries `requestId`, `traceId` and `code` (standard `{ error: { code, message, request_id } }`
  bodies only). Request ID order: `X-Request-Id` response header, then that body, then the client ID.
- `src/components/ErrorRef.tsx` shows "Reference: 8-char" under error alerts and copies the full request ID.
- `src/components/ErrorBoundary.tsx` catches render errors and shows only the session ID and last request ID.
- `src/lib/http.ts` exposes `setRequestErrorReporter` and `lastRequest` for a future Sentry-style integration.

### Backend (gateway) requirements for tracing

The production build calls `https://app.msysconsultgh.com` cross-origin, so the gateway must:

- accept the preflight `OPTIONS` on `/v1/*` and `/agent/*` and answer with
  `Access-Control-Allow-Methods: GET, POST, OPTIONS` and
  `Access-Control-Allow-Headers: Authorization, Content-Type, X-Session-Id, X-Trace-Id, X-Request-Id`
  (the app sends exactly `Accept`, `Content-Type`, `Authorization` plus the three tracing headers);
- return `Access-Control-Expose-Headers: X-Request-Id, X-Trace-Id` so the browser lets the app read the
  server's IDs - without it the app silently falls back to its own request ID;
- allow the app's origin in `Access-Control-Allow-Origin`.

The Vite dev proxy forwards the three headers and passes the upstream's headers through untouched (verified
against a local stand-in server), but it makes calls same-origin, so it cannot reveal a missing CORS
configuration. Test tracing against the deployed gateway as well.

## Tests

```bash
npm test
```

Vitest + jsdom, tests only (`src/lib/*.test.ts`). They cover the origin allowlist (including look-alike
hosts), header attachment, session rotation (login, logout, 30-minute inactivity, refresh), request/trace
ids across retries, error `request_id` extraction order, aborted requests, path normalisation, log
redaction and the ring buffer.
