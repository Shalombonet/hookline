# Deploy Hookline with Neon and Render

This guide uses Neon PostgreSQL for the database and one Render web service for the API. Render's free web service does not provide a separate always-on worker, so the API process runs the delivery loop with `RUN_WORKER_IN_API=true`.

## 1. Create a Neon database

1. Create a Neon account and a new PostgreSQL project.
2. Copy the connection string from the Neon dashboard. Use the pooled connection string when offered.
3. Keep the connection string private. It contains database credentials and should not be pasted into source files, screenshots, chat, or logs.
4. Confirm the connection string includes `sslmode=require`.

## 2. Run migrations from Windows PowerShell

From the Hookline project folder, configure the local `.env` `DATABASE_URL` with the Neon connection string. Do not put the connection string directly in a PowerShell command or print it. Keep `NODE_ENV=development` for this local migration command so the production-only web settings are not applied to the migration process.

```powershell
npm install
npm run migrate
```

The migration runner applies numbered migrations once and records them in the database. Re-running it skips migrations that have already succeeded. It does not delete database tables or data.

## 3. Generate different production keys without printing them

Do not reuse the values from your local `JWT_SECRET` or `ENCRYPTION_KEY`. The following PowerShell script generates new production-only values directly into `.env`; it prints neither value. Keep `.env` private, then enter the two production values into Render's environment settings without pasting them into chat or source control.

```powershell
$envPath = Join-Path (Get-Location) '.env'
$envLines = [System.Collections.Generic.List[string]]::new([System.IO.File]::ReadAllLines($envPath))
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$jwtBytes = New-Object byte[] 32
$random.GetBytes($jwtBytes)
$productionJwt = [Convert]::ToBase64String($jwtBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$encryptionBytes = New-Object byte[] 32
$random.GetBytes($encryptionBytes)
$productionEncryption = [BitConverter]::ToString($encryptionBytes).Replace('-', '').ToLowerInvariant()
$envLines.RemoveAll([Predicate[string]]{ param($line) $line -match '^PRODUCTION_(JWT_SECRET|ENCRYPTION_KEY)=' })
$envLines.Add("PRODUCTION_JWT_SECRET=$productionJwt")
$envLines.Add("PRODUCTION_ENCRYPTION_KEY=$productionEncryption")
[System.IO.File]::WriteAllLines($envPath, $envLines, (New-Object System.Text.UTF8Encoding($false)))
$random.Dispose()
$jwtBytes = $null
$encryptionBytes = $null
$productionJwt = $null
$productionEncryption = $null
Write-Host 'Production keys were written to .env without displaying their values.'
```

The production aliases are only a safe local staging location; the app reads `JWT_SECRET` and `ENCRYPTION_KEY`, not the `PRODUCTION_...` names. Use different production values from your local ones. Keep `ENCRYPTION_KEY` unchanged after creating production endpoints, or their stored signing secrets cannot be decrypted.

## 4. Create the Render web service

1. Push the project to a GitHub repository and connect that repository in Render.
2. Create a **Web Service** with the repository root as the root directory.
3. Use the Node runtime, the free plan, and these commands:
   - Build: `npm ci && npm run build`
   - Start: `node dist/src/db/migrate.js && node dist/src/server.js`
4. Set the health check path to `/health`.
5. Add the environment variables below in Render. Enter secret values in Render's private environment settings, not in `render.yaml` or the repository.
6. Deploy and wait for `/health` to return HTTP 200 with both API and database marked `ok`.

Render supplies `PORT` and `RENDER_EXTERNAL_URL`. Do not hard-code either value. Set `CSRF_TRUSTED_ORIGINS` to the exact HTTPS origin shown for your Render service, with no path or trailing slash.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Set to `production`; enables production security checks. |
| `PORT` | HTTP port. Render supplies this automatically. |
| `DATABASE_URL` | Neon connection string including `sslmode=require`. Keep it private. |
| `DATABASE_HOST` | Optional Docker-only host override. Leave unset on Render. |
| `DATABASE_PORT` | Optional Docker-only port override. Leave unset on Render. |
| `JWT_SECRET` | Private production session-signing value, at least 32 characters and not the example text. |
| `ENCRYPTION_KEY` | Private 64-character hexadecimal production key for endpoint secrets. |
| `COOKIE_SECURE` | Must be `true` in production so the dashboard cookie is HTTPS-only. |
| `CSRF_TRUSTED_ORIGINS` | One or more comma-separated HTTPS origins permitted for cookie-authenticated changes. |
| `RUN_WORKER_IN_API` | Set to `true` on Render's web-only free tier to run deliveries in the API process. |
| `ALLOW_LOCAL_ENDPOINTS` | Must be `false` in production. |
| `ENABLE_DEMO_RECEIVER` | Keep `false` unless intentionally enabling the signed demo receiver. |
| `DEMO_RECEIVER_URL` | Optional public demo receiver base URL when seeding on a hosted service. |
| `RENDER_EXTERNAL_URL` | Supplied by Render; used as the hosted receiver base during seeding. |
| `DEMO_EMAIL` | Optional demo account email used only if you run the seed script. |
| `DEMO_PASSWORD` | Private demo account password used only if you run the seed script. |
| `ALLOW_SEED` | Keep `false`; set to `true` only for an explicitly intended production seed command. |
| `ENDPOINTS_PER_PROJECT` | Maximum endpoints a project can register. |
| `MAX_API_KEYS_PER_PROJECT` | Maximum active API keys per project. |
| `EVENT_PAYLOAD_LIMIT_BYTES` | Maximum JSON body/event data size in bytes. |
| `DELIVERY_CONCURRENCY` | Maximum simultaneous webhook requests per worker loop. |
| `DELIVERY_RETRY_DELAYS_MS` | Five comma-separated retry delays in milliseconds. |
| `POSTGRES_DB` | Local Docker PostgreSQL database name; not used by Neon. |
| `POSTGRES_USER` | Local Docker PostgreSQL user; not used by Neon. |
| `POSTGRES_PASSWORD` | Local Docker PostgreSQL password; not used by Neon. |
| `TEST_RECEIVER_SECRET` | Optional secret for the standalone local signature-test receiver only. |
| `PRODUCTION_JWT_SECRET` | Local-only staging alias created by the key-generation script; copy its value to Render's `JWT_SECRET`. |
| `PRODUCTION_ENCRYPTION_KEY` | Local-only staging alias created by the key-generation script; copy its value to Render's `ENCRYPTION_KEY`. |

`ENABLE_DEMO_RECEIVER`, `DEMO_RECEIVER_URL`, and `RENDER_EXTERNAL_URL` are only needed if you intentionally seed a hosted demo. Do not enable seed mode for normal production operation.

## Running a one-time production seed

Normally, run `npm run seed` against a local development database. Production seeding is blocked unless `ALLOW_SEED=true` is explicitly supplied to that command and valid production configuration is present. If you choose to seed a hosted database, use your deployment's HTTPS receiver URL and disable `ALLOW_SEED` again immediately afterward. The demo password must be set privately, and seed output contains only the demo email and project ID.

## Operations and limitations

- `/health` runs a PostgreSQL check and returns HTTP 503 with a safe error body if the database is unavailable.
- The API handles SIGTERM by stopping new HTTP work, waiting for its embedded worker, and closing the database pool. A standalone worker also finishes active deliveries before closing its pool.
- Neon stores the persistent queue and delivery attempts. Keep its credentials private and retain backups according to your needs.
- Free web services can sleep, so the first request and queued delivery after idle time can be delayed.
- Delivery is at least once; receivers should deduplicate using `Webhook-Id`.
