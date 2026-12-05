# Hookline

[![CI](https://github.com/Shalombonet/hookline/actions/workflows/ci.yml/badge.svg)](https://github.com/Shalombonet/hookline/actions/workflows/ci.yml)

Hookline is a small webhook delivery service built as a backend project. An application sends an event once; Hookline finds matching endpoints, signs each request, retries temporary failures, and keeps a delivery history.

It exists to explore the parts of webhook delivery that are easy to overlook: duplicate events, slow or unavailable receivers, safe retries, tenant boundaries, and delivery visibility.

## Architecture

```mermaid
flowchart LR
    Browser[Account dashboard] --> API[Express API]
    Client[Customer application] --> API
    API --> DB[(PostgreSQL)]
    DB --> Worker[Delivery worker]
    Worker --> Receiver[Customer webhook endpoints]
    Worker --> DB
    API -. RUN_WORKER_IN_API=true .-> Worker
```

PostgreSQL stores the event queue and attempt history. The worker claims due rows from that queue; the API can also host the worker loop when a deployment has no background-worker service.

## Features

- Accounts, projects, and project API keys.
- Project-scoped endpoints, events, and deliveries.
- One event fans out to each enabled endpoint that matches its type.
- HMAC-signed JSON requests, timestamp headers, retries with exponential backoff and jitter, and replay.
- PostgreSQL `FOR UPDATE SKIP LOCKED` claims prevent two workers from claiming the same delivery.
- SSRF checks resolve and pin public destination addresses; loopback is opt-in for development only.
- API keys are stored as hashes; endpoint signing secrets are encrypted at rest.
- The dashboard shows recent events, endpoint state, delivery status, attempts, and replay actions.
- Event details and attempt history are available in accessible dialogs; event types can be filtered with a project-wide selector, and delivery status/endpoint filters are tucked into one disclosure.
- The dashboard keeps project, delivery-tab, event-filter, and delivery-filter state in the URL and account-local browser storage.
- Endpoint URLs are unique per project. The dashboard offers recent URLs, removable event-type chips, slim endpoint rows, and an accessible action menu.
- Event and delivery lists use 20-row pagination with totals and scrollable panels.
- Endpoint event types are subscriptions: **All events** receives every project event; choosing types limits delivery to exact matches. Manual event sending is available only in the configured demo account. Demo accounts can deliver only to their built-in local receiver; external endpoint creation, activation, testing, replay, event fan-out, and worker sends are blocked. Existing external demo endpoints and queued deliveries are left unchanged and are never sent. Normal accounts use the dashboard to configure endpoints and monitor events and deliveries; production applications send events server-to-server using `POST /v1/events` and the project's API key.

## Quick start

Requirements: Node.js 20.12 or newer and Docker Desktop with Docker Compose.

If you do not already have a `.env`, copy the example and fill in the local database settings, `JWT_SECRET`, and `ENCRYPTION_KEY`. If `.env` already exists, keep it and add any newly documented variables without replacing your existing keys.

```powershell
Copy-Item .env.example .env
npm ci
docker compose up --build
```

Compose starts PostgreSQL, builds the API and worker, waits for PostgreSQL, and applies migrations before the API becomes healthy. Host ports bind to loopback for local development. It uses the existing `hookline-postgres-data` volume; do not use `docker compose down -v` if you want to keep your data.

Open the dashboard at `http://localhost:3000/`, check health at `http://localhost:3000/health`, or read the API overview at [`/docs`](http://localhost:3000/docs). The OpenAPI contract is available at [`/openapi.yaml`](http://localhost:3000/openapi.yaml).

## Demo data

Set a private `DEMO_PASSWORD` in `.env`, then run:

```powershell
npm run seed
```

The script prints the demo email and project ID, never the password or endpoint keys. The login instructions are in [docs/demo-login.md](./docs/demo-login.md). It creates two signed demo receiver endpoints and 40 events with representative success, retry, and failure histories. These seeded attempt rows are sample history, not performance measurements.

In development, `ENABLE_DEMO_RECEIVER=true` enables the built-in signed receiver, and `ALLOW_LOCAL_ENDPOINTS=true` permits its loopback URL. Both are rejected in production. Do not seed demo accounts or sample data into a firm production database. The dashboard shows a failure toggle only for the seeded `Retry and failure demo` endpoint. It switches that receiver between HTTP 200 and HTTP 500 so retries can be observed. Only normal accounts can configure real external endpoints; the demo account cannot send webhook requests to arbitrary destinations. There is no separate demo page or terminal walkthrough command; `npm run seed` creates the demo data.

## Problems I solved

- **Delivery processing:** each matching endpoint gets a pending delivery; failures retry with increasing delays and jitter before becoming terminal.
- **Safe concurrency:** workers use `FOR UPDATE SKIP LOCKED`, and stale processing locks can be reclaimed.
- **Idempotent intake:** a project-scoped `Idempotency-Key` returns the original event rather than creating duplicate work.
- **Signed requests and replay protection:** requests include an HMAC signature over the timestamp and exact raw JSON body; the demo receiver also rejects stale timestamps.
- **SSRF protection:** endpoint URLs are resolved at create/update time and again before delivery; unsafe IP ranges are blocked and approved addresses are pinned.
- **Secret handling:** API keys are SHA-256 hashed, and endpoint secrets use AES-256-GCM encryption.
- **Tenant isolation:** reads and mutations are scoped to the current project and account, with database-backed cross-tenant tests.

## API and verification

The browser-friendly API overview is at [`/docs`](http://localhost:3000/docs). The full machine-readable contract is in [openapi.yaml](./openapi.yaml) and served at `/openapi.yaml`.

The complete PostgreSQL-backed test suite and build can be run with:

```powershell
npm run typecheck
npm test
npm run build
```

PostgreSQL must be running and migrations applied first. If the Compose delivery worker is running, pause it with `docker compose stop worker` before the test suite so it cannot claim test deliveries; restart it afterward with `docker compose start worker`. `npm run migrate` is safe to repeat. The GitHub Actions workflow is at [.github/workflows/ci.yml](./.github/workflows/ci.yml).

## Deployment

The deployment walkthrough covers Neon PostgreSQL, a Render API web service plus a separate background worker, production secrets, cookies, CSRF, and proxy settings: [docs/deployment.md](./docs/deployment.md).

Use always-on services for production workloads. Keep `RUN_WORKER_IN_API=false` when the dedicated worker is running; free services can sleep and are only suitable for a demo.

The load-test status and measurements are tracked honestly in [docs/performance.md](./docs/performance.md). No performance numbers are published until an approved load test has been run.

## Security

See [docs/security.md](./docs/security.md) for destination checks, local receiver settings, request limits, and key handling. Keep `.env` local and private. Never put its contents, API keys, endpoint secrets, or production credentials in source control, screenshots, chat, or logs.

## Known limitations

- Delivery is **at least once**. A receiver should deduplicate using `Webhook-Id` because a timeout can happen after the receiver processed a request.
- PostgreSQL is both the persistent queue and the database; it is not a separate message broker.
- Retry delays are configurable. The defaults prioritize reliability over fast demo feedback.
- Rate limits are process-local and need a shared store before horizontal API scaling.
- SSO, MFA, email verification, password reset, billing, and a firm-specific audit trail are not implemented.
- This is a portfolio MVP, not a certified or independently audited enterprise service. Complete a firm-specific security and operational review before using it for company data.
