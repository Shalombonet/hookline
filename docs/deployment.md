# Production deployment: Render and Neon

This guide prepares Hookline for a single-region Render and Neon deployment. Use an always-on Render web service and a separate background worker for firm workloads; free services can sleep and delay webhook delivery. This setup is a production deployment guide, not a security certification or a guarantee of a particular service level.

## 1. Create a Neon database

1. Create a Neon project in the same region as the Render services where possible.
2. Choose a plan with backup retention and point-in-time recovery appropriate for the business data.
3. Use a Neon connection string with TLS enabled (`sslmode=require`) and store it only in Render's private environment settings.
4. Do not expose PostgreSQL to the public internet. Restrict database access to the application where the selected Neon plan supports it.

## 2. Store production secrets

Generate a unique `JWT_SECRET` and `ENCRYPTION_KEY` with the company's approved password manager or secret manager. Set them directly in a Render environment group or the service's private environment settings. Do not reuse local `.env` values, store production values in the repository, print them, or paste them into chat. The application requires `JWT_SECRET` to be at least 32 characters and `ENCRYPTION_KEY` to be exactly 64 hexadecimal characters.

Keep the same production `ENCRYPTION_KEY` for the lifetime of encrypted endpoint secrets. Changing it without a planned key migration makes those secrets unreadable.

## 3. Create the Render API web service

Use an always-on plan. Configure the service with:

- Build command: `npm ci && npm run build`
- Pre-deploy command: `node dist/src/db/migrate.js`
- Start command: `node dist/src/server.js`
- Health check path: `/health`

Render terminates inbound TLS and forwards requests to the web service. Set `TRUST_PROXY_HOPS=1` so Express uses the client address from Render's single trusted proxy for IP-based rate limits. Do not set it to `true` or trust arbitrary forwarded headers.

The migration command runs before the new web release starts. Migrations should remain additive and compatible with the currently running release; test them against a staging database and verify a restorable backup before production changes.

## 4. Create the Render background worker

Create a separate Render **Background Worker** from the same repository and branch:

- Build command: `npm ci && npm run build`
- Start command: `node dist/src/worker.js`
- Use the same `DATABASE_URL`, `JWT_SECRET`, and `ENCRYPTION_KEY` as the API service.
- Set `RUN_WORKER_IN_API=false`; do not run both an embedded worker and a dedicated worker unintentionally.

Use an environment group for shared settings where appropriate. Render supplies `PORT` to the web service. Set `CSRF_TRUSTED_ORIGINS` to the exact HTTPS origin for the dashboard, with no path or trailing slash.

## Production environment variables

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Set to `production`; enables production security checks. |
| `PORT` | HTTP port. Render supplies this automatically. |
| `DATABASE_URL` | Neon connection string including `sslmode=require`. Keep it private. |
| `JWT_SECRET` | Private production session-signing value, at least 32 characters and not the example text. |
| `ENCRYPTION_KEY` | Private 64-character hexadecimal production key for endpoint secrets. |
| `COOKIE_SECURE` | Must be `true` in production so the dashboard cookie is HTTPS-only. |
| `CSRF_TRUSTED_ORIGINS` | One or more comma-separated HTTPS origins permitted for cookie-authenticated changes. |
| `TRUST_PROXY_HOPS` | Set to `1` for Render's reverse proxy so IP-based limits use the client address. |
| `RUN_WORKER_IN_API` | Keep `false` when using the separate background worker. |
| `ALLOW_LOCAL_ENDPOINTS` | Must be `false` in production. |
| `ENABLE_DEMO_RECEIVER` | Must be `false` in production. |
| `ALLOW_SEED` | Keep `false`; do not seed demo accounts into a firm production database. |
| `ENDPOINTS_PER_PROJECT` | Maximum endpoints a project can register. |
| `MAX_API_KEYS_PER_PROJECT` | Maximum active API keys per project. |
| `EVENT_PAYLOAD_LIMIT_BYTES` | Maximum JSON body/event data size in bytes. |
| `DELIVERY_CONCURRENCY` | Maximum simultaneous webhook requests per worker loop. |
| `DELIVERY_RETRY_DELAYS_MS` | Five comma-separated retry delays in milliseconds. |
| `DATABASE_HOST` / `DATABASE_PORT` | Docker-only overrides; leave unset on Render. |

The demo variables, `POSTGRES_*`, and `TEST_RECEIVER_SECRET` are not needed for a normal firm deployment. Do not enable the built-in demo receiver or seed demo accounts in the production database. Use a separate staging environment if you need to demonstrate sample data.

## Operations and limitations

- `/health` checks PostgreSQL only. Monitor the API and worker through Render, and alert on repeated delivery failures and database health issues.
- The API and standalone worker handle SIGTERM and finish active work before closing their database pools.
- Rate limits use in-process memory. They reset on restart and are not shared across multiple API instances; horizontal API scaling requires a shared rate-limit store, which this project does not currently provide.
- Configure Neon backup retention/PITR to match business requirements and rehearse restoring into a separate database before relying on it.
- Delivery is at least once; receivers must deduplicate using `Webhook-Id`.
- The app does not currently provide SSO, MFA, email verification, password reset, billing, or a firm-specific audit trail. Confirm these are not requirements before onboarding real company users.
- Complete a staging deployment, a security review, a restore drill, and a failure/replay exercise before production traffic. This guide alone does not certify the service for regulated or high-availability workloads.
