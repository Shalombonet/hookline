# Hookline Stage Progress

## Stage 1 — Project setup — Complete

- Built the TypeScript/Express project, validated configuration, health route, PostgreSQL Compose service, and README startup instructions.
- Tests: build and health-route checks passed in the prior stage verification.
- Unfinished: none recorded.

## Stage 2 — Database migrations — Complete

- Built the numbered migration runner and initial users, projects, keys, endpoints, events, deliveries, and attempt tables.
- Tests: migration and table checks passed in the prior stage verification.
- Unfinished: none recorded.

## Stage 3 — Accounts, projects, and API keys — Complete

- Built owner registration/login/logout/me, project management, API key management, and scoped authentication.
- Tests: owner and tenancy tests passed in the prior stage verification.
- Unfinished: Stage 8 will expand cross-route tenant-isolation coverage.

## Stage 4 — Endpoints and event intake — Complete

- Built project-scoped endpoint/event routes, endpoint secret encryption, idempotency, and event fan-out.
- Tests: endpoint, event, fan-out, and idempotency checks passed in the prior stage verification.
- Unfinished: Stage 7 still needs SSRF validation and delivery-time address pinning.

## Stage 5 — Delivery worker — Complete

- Built signed webhook delivery, atomic claiming, stale-lock recovery, bounded concurrency, graceful shutdown, the optional API worker, signature-verification docs, and a local test receiver.
- Tightened receiver output so it no longer prints signature headers or payloads.
- Tests: Stage 5 worker scenarios passed again with the full database-backed suite during Stage 6 verification.
- Unfinished: none recorded.

## Stage 6 — Retries and replay — Complete

- Built configurable retry delays with jitter, terminal failure after the final retry, 410 endpoint disabling, replay-cycle tracking, project-scoped delivery list/detail/replay routes, and an endpoint test-delivery route.
- Added migration 002, retry configuration tests, worker retry/410 tests, and delivery-route tests.
- Tests: migration 002 applied; full PostgreSQL-backed suite passed (16 tests), TypeScript build passed, and Compose configuration validated. Worker tests cover retry exhaustion, HTTP 410 endpoint disabling, disjoint worker claims, lock recovery, and graceful shutdown. Route tests cover replay history and tenant scope.
- Unfinished: Stage 8 will broaden the per-route tenancy, rate-limit, and security test matrix.

## Stage 7 — SSRF protection — Complete

- Built endpoint URL validation and DNS/IP checks on create, update, and immediately before each delivery. Unsafe addresses are rejected and approved addresses are pinned; localhost is development-only and opt-in.
- Added authentication and project rate limits with `Retry-After`, endpoint and API-key caps, payload-size configuration, and `docs/security.md`.
- Tests: the full PostgreSQL-backed suite passed (23 tests), including public/private DNS checks, API/auth rate limiting, endpoint/event protections, worker revalidation, timeout handling, and tenant isolation. TypeScript build and Compose validation passed.
- Unfinished: none recorded.

## Stage 8 — Tests and CI — Complete

- Added PostgreSQL-backed GitHub Actions CI using a PostgreSQL 16 service, runtime-generated temporary application keys, migrations, the TypeScript build, and the full test suite.
- Expanded route tests for cross-tenant event/key creation, endpoint test-delivery isolation, and the separate API-key and client-IP rate limits. Existing worker tests cover signatures, retries/exhaustion, replay behavior, concurrency, stale-lock recovery, SSRF revalidation, and 410 handling against local HTTP receivers and PostgreSQL.
- Tests: all 31 tests and the TypeScript build pass locally. The first public GitHub Actions run also passed the PostgreSQL-backed suite and build.
- Unfinished: none recorded.

## Stage 9 — Dashboard and OpenAPI — Complete

- Built a responsive plain HTML/CSS/JavaScript dashboard for owner sign-in, project selection/creation, endpoint management, event intake, delivery status, attempt summaries, and replay. Endpoint secrets appear in a text-only one-time dialog.
- Added the root `openapi.yaml`, served it at `/openapi.yaml`, and documented the dashboard and API contract in the README.
- Tests: all 24 PostgreSQL-backed tests pass, including dashboard asset and OpenAPI route checks; TypeScript build, dashboard JavaScript syntax check, Compose validation, and OpenAPI component-reference checks pass. The local browser displayed the unauthenticated dashboard as expected.
- Unfinished: none recorded.

## Stage 10 — Deployment and portfolio finish — Complete

- Added a non-root multi-stage Docker image, Compose API/worker/database services, startup migrations, database-aware health reporting, shutdown handling, and a signed opt-in demo receiver with an idempotent demo seed script.
- Added Neon/Render deployment instructions, demo sign-in instructions, security notes, and measured local performance results with methodology and limitations. Updated the portfolio README and added a `typecheck` script. Updated existing Zod and Vitest dependencies to patched releases and pinned nodemon before its vulnerable transitive dependency change. Added the user-approved Autocannon development dependency for the local load test.
- Tests: after a clean `npm ci`, all 29 database-backed tests pass; typecheck, build, dashboard JavaScript syntax, Compose validation, and full `npm audit` pass with zero reported vulnerabilities. The three 30-second load runs each accepted and delivered 30 events with HTTP 202 and no 429s, HTTP errors, network errors, or timeouts. Docker startup/migrations and repeat migration, demo seeding twice without duplicates, signed success/failure delivery, database-down 503 and recovery, SIGTERM stop/restart, and preservation of the existing named database volume were verified.
- Unfinished: none recorded. The live API, database, and worker are healthy; the original named database volume remains intact.

## Repository verification note

- `.env` is ignored by `.gitignore` and is not committed. The initial commit contains 65 project files; scanning staged content found no local secret values or high-risk credential patterns. The public repository contains that commit, and its GitHub Actions run passed.

## UI redesign — Complete

- Removed the standalone `/demo/` page and demo navigation. Kept the signed demo receiver API route and moved the failure control into the seeded demo endpoint card in the dashboard.
- Simplified the login and create-account screens to one centered card. Removed the login marketing area, owner/account marketing copy, gradients, decorative branding, and standalone demo copy.
- Changed the account password minimum to 8 characters in the server, browser form, tests, and documentation.
- Replaced the old CSS with flat neutral surfaces, blue focus and primary colors, 6px radii, system typography, 44px controls, and neutral status dot colors.
- Replaced the favicon with a plain blue geometric outline. Removed the letter mark and all H logo tiles from dashboard and docs UI.
- Fixed account email/password terminology, password show/hide controls, inline confirmation validation, event details, attempt logs, retry text, failed delivery filtering, and replay controls.
- Updated the demo receiver failure response from HTTP 503 to HTTP 500 in the API, receiver test, and future seed history. Existing database rows were not changed.

- Tests: typecheck passed; JavaScript syntax check passed; the full suite passed with 31 tests; build passed. Docker Compose API and database health checks passed, and the API and worker were rebuilt/restored.
- Browser: registration, mismatched-password validation, show/hide controls, dashboard empty state, and login screens worked. At 360px and 768px, document width matched viewport width and no horizontal overflow was found. A Playwright console listener reported no dashboard console errors at 768px.
- Follow-up touch check: Chrome DevTools Protocol touch emulation at 360px and 768px successfully activated the failed-delivery filter, event detail dialog, and attempt-history dialog. Neither viewport had horizontal overflow or browser console errors. Interactive controls measured at least 44px; the native checkbox is 18px inside a 44px-high clickable label.
- Keyboard checks passed for login/register navigation, password show/hide, registration mismatch validation, delivery filters, event and attempt dialogs, and the demo failure switch. Mouse opening of the live event and attempts dialogs also passed. A full Tab-by-Tab audit of every dashboard action was not performed.
- Screenshots captured in the conversation (not saved in the repository): dashboard/demo failure setting at 360px; live event details at 768px; live delivery attempt history at 768px. No one-time secrets were visible.
- Demo sign-in docs now state the seed script's 12–72 UTF-8 byte password requirement and distinguish it from the 8-character account registration minimum.
- After user approval, repaired the existing enabled demo-project endpoint URL to use its own receiver ID and success mode. Its secret and prior delivery history were left unchanged. A test event was queued and verified as succeeded with HTTP 200.
- New live test record intentionally left in the database: event `ca1a0cbe-7a24-46dc-a51c-4f5cbc45d1d8`, delivery `e954ccf9-4c30-4553-90ab-19a16c91b970`.
- The `/demo/` page returns HTTP 404 as intended.
- Browser-test account left in place: `redesign-check@example.invalid`; it has no project or delivery rows.
- Secrets: `.env` remains ignored, `ENCRYPTION_KEY` is valid 64-character hex, `JWT_SECRET` is at least 32 characters, and `DATABASE_URL` is present. Existing values were kept unchanged. The committed content was checked against local secret values and high-risk credential patterns without printing values; no matches were found.

### UI redesign files changed

- `public/index.html`
- `public/styles.css`
- `public/app.js`
- `public/favicon.svg`
- `public/docs/index.html`
- `public/demo/index.html` removed
- `public/demo/demo.js` removed
- `src/routes/auth.ts`
- `src/routes/demoReceiver.ts`
- `scripts/seed.ts`
- `tests/app.test.ts`
- `tests/demoReceiver.test.ts`
- `README.md`
- `docs/demo-login.md`
- `PROGRESS.md`
- Existing demo endpoint URL updated with user approval (no source file).

### GitHub release — Complete

- Published the initial commit to the public repository `https://github.com/Shalombonet/hookline` on `main`; the README badge points to `.github/workflows/ci.yml`.
- `.env` is excluded while `.env.example` is committed. Before the initial push, staged project files were checked against local secret values and high-risk credential patterns without printing values; no matches were found.
- GitHub Actions completed successfully for the initial push, including the PostgreSQL-backed tests and TypeScript build.

## Production readiness preparation — In progress

- Target selected: Render API web service with Neon PostgreSQL and a separate background worker.
- Added explicit production proxy-hop validation, disabled the demo receiver in production configuration, and restricted local Compose host ports to loopback.
- Reworked deployment guidance to use provider-managed secrets, always-on services, pre-deploy migrations, backups, and a separate worker. Added production dependency auditing to CI.
- Tests: typecheck, all 31 tests, build, `npm audit --omit=dev`, and Compose validation passed. The local API, database, and worker are healthy; the existing database volume was preserved.
- Unfinished: no provider deployment, hosted database restore drill, shared rate-limit store, MFA/SSO/password recovery, or independent firm security review has been completed. Do not describe this portfolio MVP as certified or firm-ready.

## Stage 11 — Dashboard investigations and usability pass — In progress

- Investigated and corrected placeholder-as-value behavior in the dashboard: endpoint URLs and event types start empty, event data starts empty, and required fields show inline errors and receive focus.
- Added project, delivery-tab, event-filter, and delivery-endpoint URL/localStorage persistence with account/project scoping and quiet fallback.
- Added application-level duplicate URL rejection per project and update-instead-of-copy behavior for matching endpoint URLs.
- Rebuilt the endpoints panel as a compact URL/type row, recent URL datalist, removable event chips, slim rows, search, accessible menu, edit dialog, and confirmation dialogs.
- Added live send matching previews, recent event types, JSON-object validation, no-match second-click confirmation, and send-result details.
- Added event/delivery pagination totals, 20-row Load more controls, status/endpoint/type filters, and scrollable lists and attempt history.
- Added the exact placeholder text sweep, one placeholder color variable, and accessible form attributes across the dashboard.
- Left `EVENT_RETENTION_DAYS` and cleanup implementation unimplemented; only the proposed safety and testing approach is documented.
- Left the existing `"Production events"` / `https://example.com/webhooks` demo-account endpoint unchanged. It was identified in the live database and was not deleted.
- Final automated verification: `npm run typecheck` passed, `npm run build` passed, JavaScript syntax passed, and all 31 PostgreSQL-backed tests passed after the Compose worker was paused to prevent test-delivery claiming.
- The project has no `lint` npm script, so no separate lint command was available.
- Manual browser checks at 360px/768px, brand-new-account/demo-account interaction, and visual light/dark placeholder contrast were not performed by an available browser automation session.
- Fixed endpoint add-row overflow by replacing fixed URL/type column minimums with fluid grid columns and explicit grid areas. Verified no document or panel overflow at 360px, 768px, and 1058px.
- Normal owner accounts now have a monitoring/configuration dashboard only; manual event sending is shown only for the configured demo account. Authentication responses expose a boolean demo-account flag, not the configured demo email.
- Demo accounts are now restricted to the built-in local receiver: endpoint creation and unsafe endpoint activation/test/replay are rejected, event fan-out excludes external destinations, and the worker refuses to claim existing external demo deliveries without changing their rows. The dashboard visibly marks those endpoints as blocked and explains that queued deliveries remain untouched.
- Replaced the duplicate Events text searches with a project-wide event-type dropdown backed by the additive `available_types` field on `GET /v1/events`. Delivery status and endpoint selectors now sit inside one collapsed Filters disclosure, with the redundant Recent/Failed controls removed.
