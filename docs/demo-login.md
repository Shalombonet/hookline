# Demo account sign-in

1. Choose a private password of 12 to 72 UTF-8 bytes and set it as `DEMO_PASSWORD` in `.env`. This seed-specific minimum is separate from the 8-character minimum for account registration.
2. Set `DEMO_EMAIL` to an email address not already used by another Hookline account.
3. Run `npm run seed`. The command prints only the demo email and project ID.
4. Open the dashboard and enter that email and the password you saved in `.env`.

The seed command never prints the password, endpoint signing secrets, or API keys. If the demo email already belongs to an account with a different password, seeding stops without changing that account. Choose a different `DEMO_EMAIL` rather than resetting an existing user's password.

The seeded attempt history is illustrative dashboard data. New requests to the built-in receiver are signed and verified by the receiver before it returns success, failure, or a delayed response. The dashboard shows a failure switch only on the seeded `Retry and failure demo` endpoint. It makes that receiver return HTTP 500; the delivery worker then applies its normal retry schedule. Real endpoints use the same signed delivery, retry, failure, and replay behavior.

The demo receiver is an API route, not a separate page. There is no terminal walkthrough command; `npm run seed` creates the demo account and records.
