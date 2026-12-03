# Verifying Hookline webhook signatures

Hookline sends the event as JSON and signs the exact UTF-8 request bytes. The signature is:

```text
v1=<hex HMAC-SHA256 of "<Webhook-Timestamp>.<raw request body>">
```

Verify the timestamp and signature against the raw body before parsing or acting on the event. This small Node.js receiver rejects requests older than five minutes:

```js
// This function verifies a Hookline timestamp and signature against raw request bytes.
function verifyWebhook(headers, rawBody, secret) {
  const timestamp = headers['webhook-timestamp'];
  const signature = headers['webhook-signature'];
  const timestampSeconds = Number(timestamp);
  const ageSeconds = Math.floor(Date.now() / 1000) - timestampSeconds;

  if (
    typeof timestamp !== 'string' ||
    !Number.isInteger(timestampSeconds) ||
    ageSeconds > 300 ||
    ageSeconds < -30 ||
    typeof signature !== 'string' ||
    !/^v1=[0-9a-f]{64}$/.test(signature)
  ) {
    return false;
  }

  const expected = require('node:crypto')
    .createHmac('sha256', secret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawBody)
    .digest();
  const received = Buffer.from(signature.slice(3), 'hex');

  return received.length === expected.length &&
    require('node:crypto').timingSafeEqual(received, expected);
}
```

Use the plaintext endpoint secret returned at creation or rotation. Store it securely. Do not verify against parsed and re-serialized JSON; the bytes must match what Hookline signed.

## Local test receiver

The local-only `scripts/test-receiver.ts` reports only safe request metadata and whether signature verification passed. It does not print request headers, signatures, or bodies. Start it with:

```powershell
npm run test-receiver -- --port 4000 --status 200
```

It accepts a secret through `TEST_RECEIVER_SECRET` or `--secret` and verifies signatures when one is provided. To simulate a server error, use `--status 500`. Keep this receiver bound to loopback and do not use it as a production webhook.

The optional built-in dashboard demo receiver is enabled with `ENABLE_DEMO_RECEIVER=true`. It verifies the signature and timestamp before returning its selected demo response.
