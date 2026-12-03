# Hookline security notes

## Webhook destination URLs

Endpoint URLs must use HTTP or HTTPS, contain no credentials, and use HTTPS in production. Hookline resolves every destination when an endpoint is created or its URL is updated, checks every returned address, and rejects private, loopback, link-local, metadata, reserved, IPv4-mapped, and other non-public addresses.

The worker repeats DNS resolution immediately before sending every delivery. It pins the socket to one of the checked public addresses, so a DNS change between validation and connection cannot redirect the request to an unchecked address. DNS results containing even one prohibited address are rejected.

Loopback receivers are allowed only when both `NODE_ENV=development` and `ALLOW_LOCAL_ENDPOINTS=true`. Keep this option disabled outside local development. Private network and metadata addresses remain blocked even when local endpoints are enabled.

## Limits and authentication

- JSON request bodies and event data default to a 256 KiB cap (`EVENT_PAYLOAD_LIMIT_BYTES`).
- Projects default to a maximum of 20 endpoints and 10 active API keys; configure `ENDPOINTS_PER_PROJECT` and `MAX_API_KEYS_PER_PROJECT` to change those caps.
- Account registration and login are rate limited per client IP and return `Retry-After` when the limit is reached.
- Versioned project routes have per-IP and per-API-key rate limits.
- API keys are stored only as SHA-256 hashes. Endpoint signing secrets are encrypted with AES-256-GCM using `ENCRYPTION_KEY`.
- `.env` contains local secrets and is excluded by `.gitignore`. Never commit it, print its contents, or include secrets in logs.

## Production dashboard settings

- Production requires a strong private `JWT_SECRET`, a 64-character hexadecimal `ENCRYPTION_KEY`, `COOKIE_SECURE=true`, and one or more exact HTTPS values in `CSRF_TRUSTED_ORIGINS`.
- Cookie-authenticated state-changing requests must include `X-Requested-With: hookline` and an `Origin` matching `CSRF_TRUSTED_ORIGINS`.
- `ALLOW_LOCAL_ENDPOINTS=true` is rejected in production. Keep the demo receiver disabled unless you intentionally use it for a demo.
- The built-in demo receiver verifies the HMAC using the endpoint's stored secret and rejects stale timestamps. It does not write request headers or bodies to logs.
