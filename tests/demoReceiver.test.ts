// This file checks that the demo receiver validates signed webhook requests.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { pool } from "../src/db/pool";
import { createWebhookSignature } from "../src/services/delivery";
import { encryptEndpointSecret, generateEndpointSecret } from "../src/services/endpointSecrets";

const app = createApp();
const ownerId = randomUUID();
const projectId = randomUUID();
const endpointId = randomUUID();
const eventId = randomUUID();
const endpointSecret = generateEndpointSecret();

// Adds only isolated demo receiver rows to the test database.
async function createSignedDemoWebhookRows(): Promise<void> {
  await pool.query(
    "INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)",
    [ownerId, `${ownerId}@hookline.test`, "test-only-password-hash"],
  );
  await pool.query(
    "INSERT INTO projects (id, user_id, name) VALUES ($1, $2, $3)",
    [projectId, ownerId, "Demo receiver test"],
  );
  await pool.query(
    `INSERT INTO endpoints (id, project_id, url, event_types, secret_encrypted)
     VALUES ($1, $2, $3, '{}', $4)`,
    [
      endpointId,
      projectId,
      "http://127.0.0.1/demo-receiver-test",
      encryptEndpointSecret(endpointSecret),
    ],
  );
  await pool.query(
    "INSERT INTO events (id, project_id, type, payload) VALUES ($1, $2, $3, $4::jsonb)",
    [eventId, projectId, "demo.test", JSON.stringify({ test: true })],
  );
  await pool.query(
    "INSERT INTO deliveries (event_id, endpoint_id) VALUES ($1, $2)",
    [eventId, endpointId],
  );
}

// Removes the receiver test's isolated database rows and closes the shared pool.
async function removeSignedDemoWebhookRows(): Promise<void> {
  await pool.query("DELETE FROM users WHERE id = $1", [ownerId]);
  await pool.end();
}

// Sends a raw-body webhook with caller-selected signature values.
function sendDemoWebhook(
  mode: string,
  timestamp: string,
  signature: string,
): ReturnType<ReturnType<typeof request>["post"]> {
  const rawBody = JSON.stringify({ test: true });

  return request(app)
    .post(`/demo/receiver/${endpointId}/${mode}`)
    .set("Content-Type", "application/json")
    .set("Webhook-Id", eventId)
    .set("Webhook-Timestamp", timestamp)
    .set("Webhook-Signature", signature)
    .send(rawBody);
}

// Confirms a valid signature succeeds while invalid or stale signatures are rejected.
async function checkSignatureValidation(): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const validSignature = createWebhookSignature(endpointSecret, timestamp, JSON.stringify({ test: true }));
  const accepted = await sendDemoWebhook("success", timestamp, validSignature);
  const rejected = await sendDemoWebhook("success", timestamp, "v1=" + "0".repeat(64));
  const staleTimestamp = (Number(timestamp) - 301).toString();
  const staleSignature = createWebhookSignature(
    endpointSecret,
    staleTimestamp,
    JSON.stringify({ test: true }),
  );
  const stale = await sendDemoWebhook("success", staleTimestamp, staleSignature);

  expect(accepted.status).toBe(200);
  expect(rejected.status).toBe(401);
  expect(stale.status).toBe(401);
}

// Confirms the signed failure mode returns HTTP 500 for worker retries.
async function checkFailureMode(): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createWebhookSignature(endpointSecret, timestamp, JSON.stringify({ test: true }));
  const response = await sendDemoWebhook("fail", timestamp, signature);

  expect(response.status).toBe(500);
}

describe("signed demo receiver", () => {
  beforeAll(createSignedDemoWebhookRows);
  afterAll(removeSignedDemoWebhookRows);

  it("accepts valid signatures and rejects invalid or stale ones", checkSignatureValidation);
  it("returns a retryable failure response in failure mode", checkFailureMode);
});
