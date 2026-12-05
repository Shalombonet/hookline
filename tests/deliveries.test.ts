// This file checks project-scoped delivery routes and test endpoint event creation.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { pool } from "../src/db/pool";

const app = createApp();
const testEmails: string[] = [];

// Confirms the retry and replay migration is applied before route tests run.
async function ensureRetrySchemaIsReady(): Promise<void> {
  const result = await pool.query<{ name: string }>(
    "SELECT name FROM migrations WHERE name = $1",
    ["002_delivery_retries_and_replays.sql"],
  );
  expect(result.rows).toHaveLength(1);
}

// Removes only this test's users and closes its database pool.
async function removeDeliveryTestAccounts(): Promise<void> {
  if (testEmails.length > 0) {
    await pool.query("DELETE FROM users WHERE email = ANY($1::text[])", [testEmails]);
  }

  await pool.end();
}

// Exercises delivery list, details, replay, test-event, and tenant-scope behavior.
async function checkDeliveryRoutes(): Promise<void> {
  const ownerA = request.agent(app);
  const ownerB = request.agent(app);
  const emailA = `delivery-route-a-${randomUUID()}@hookline.test`;
  const emailB = `delivery-route-b-${randomUUID()}@hookline.test`;
  const password = "Long-enough-password-123!";
  testEmails.push(emailA, emailB);

  expect((await ownerA.post("/auth/register").send({ email: emailA, password })).status).toBe(201);
  expect((await ownerB.post("/auth/register").send({ email: emailB, password })).status).toBe(201);
  const projectAResponse = await ownerA
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Delivery route project A" });
  const projectBResponse = await ownerB
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Delivery route project B" });
  const projectAId = projectAResponse.body.project.id as string;
  const projectBId = projectBResponse.body.project.id as string;
  expect(projectAResponse.status).toBe(201);
  expect(projectBResponse.status).toBe(201);

  const endpointAResponse = await ownerA
    .post("/v1/endpoints")
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({ url: "http://127.0.0.1:9/delivery-route-test" });
  expect(endpointAResponse.status).toBe(201);
  const endpointAId = endpointAResponse.body.endpoint.id as string;

  const eventAResponse = await ownerA
    .post("/v1/events")
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({ type: "delivery.route.test", data: { test: true } });
  expect(eventAResponse.status).toBe(202);
  const eventAId = eventAResponse.body.event_id as string;
  const deliveryId = (
    await pool.query<{ id: string }>(
      "SELECT id FROM deliveries WHERE event_id = $1 AND endpoint_id = $2",
      [eventAId, endpointAId],
    )
  ).rows[0].id;

  await pool.query(
    `UPDATE deliveries
     SET status = 'failed', attempt_count = 1, last_status_code = 500,
         last_error = 'HTTP 500', next_attempt_at = now() + interval '28 minutes'
     WHERE id = $1 AND event_id = $2`,
    [deliveryId, eventAId],
  );
  await pool.query(
    `INSERT INTO delivery_attempts
       (delivery_id, attempt_number, replay_number, started_at, duration_ms, status_code, response_snippet, error)
     VALUES ($1, 1, 0, now() - interval '1 minute', 27, 500, 'receiver returned 500', 'HTTP 500')`,
    [deliveryId],
  );

  const deliveryList = await ownerA
    .get(`/v1/deliveries?status=failed&endpoint_id=${endpointAId}&limit=1&page=1`)
    .set("X-Project-Id", projectAId);
  expect(deliveryList.status).toBe(200);
  expect(deliveryList.body.pagination).toMatchObject({ page: 1, limit: 1, total: 1 });
  expect(deliveryList.body.deliveries.map((delivery: { id: string }) => delivery.id))
    .toContain(deliveryId);

  const deliveryDetails = await ownerA
    .get(`/v1/deliveries/${deliveryId}`)
    .set("X-Project-Id", projectAId);
  expect(deliveryDetails.status).toBe(200);
  expect(deliveryDetails.body.delivery.event_id).toBe(eventAId);
  expect(deliveryDetails.body.delivery.status).toBe("failed");
  expect(deliveryDetails.body.delivery.last_status_code).toBe(500);
  expect(new Date(deliveryDetails.body.delivery.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
  expect(deliveryDetails.body.attempts).toHaveLength(1);
  expect(deliveryDetails.body.attempts[0]).toMatchObject({
    attempt_number: 1,
    status_code: 500,
    duration_ms: 27,
    response_snippet: "receiver returned 500",
    error: "HTTP 500",
  });
  expect(deliveryDetails.body.attempts[0].started_at).toBeTruthy();

  const replayResponse = await ownerA
    .post(`/v1/deliveries/${deliveryId}/replay`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline");
  expect(replayResponse.status).toBe(202);
  expect(replayResponse.body).toMatchObject({
    delivery_id: deliveryId,
    replay_count: 1,
    status: "pending",
  });

  const replayedDetails = await ownerA
    .get(`/v1/deliveries/${deliveryId}`)
    .set("X-Project-Id", projectAId);
  expect(replayedDetails.body.delivery.attempt_count).toBe(0);
  expect(replayedDetails.body.attempts).toHaveLength(1);
  expect(replayedDetails.body.attempts[0].replay_number).toBe(0);

  const testDelivery = await ownerA
    .post(`/v1/endpoints/${endpointAId}/test`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline");
  expect(testDelivery.status).toBe(202);
  expect(testDelivery.body).toMatchObject({ status: "pending" });
  const testEvent = await pool.query<{ type: string }>(
    "SELECT type FROM events WHERE id = $1 AND project_id = $2",
    [testDelivery.body.event_id, projectAId],
  );
  expect(testEvent.rows[0].type).toBe("hookline.test");

  const foreignTestDelivery = await ownerB
    .post(`/v1/endpoints/${endpointAId}/test`)
    .set("X-Project-Id", projectBId)
    .set("X-Requested-With", "hookline");
  expect(foreignTestDelivery.status).toBe(404);

  const foreignDetails = await ownerB
    .get(`/v1/deliveries/${deliveryId}`)
    .set("X-Project-Id", projectBId);
  const foreignReplay = await ownerB
    .post(`/v1/deliveries/${deliveryId}/replay`)
    .set("X-Project-Id", projectBId)
    .set("X-Requested-With", "hookline");
  expect(foreignDetails.status).toBe(404);
  expect(foreignReplay.status).toBe(404);

  const foreignList = await ownerB
    .get("/v1/deliveries")
    .set("X-Project-Id", projectBId);
  expect(foreignList.status).toBe(200);
  expect(foreignList.body.deliveries.map((delivery: { id: string }) => delivery.id))
    .not.toContain(deliveryId);

  const machineKeyResponse = await ownerA
    .post(`/projects/${projectAId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Delivery rate limit key" });
  expect(machineKeyResponse.status).toBe(201);
  const machineKey = machineKeyResponse.body.api_key.key as string;
  let rateLimitedResponse;

  for (let attempt = 0; attempt < 101; attempt += 1) {
    rateLimitedResponse = await request(app)
      .get("/v1/events")
      .set("Authorization", `Bearer ${machineKey}`);
  }

  expect(rateLimitedResponse?.status).toBe(429);
  expect(rateLimitedResponse?.headers["retry-after"]).toBeTruthy();

  for (let attempt = 0; attempt < 301; attempt += 1) {
    rateLimitedResponse = await ownerA
      .get("/v1/events")
      .set("X-Project-Id", projectAId);
  }

  expect(rateLimitedResponse?.status).toBe(429);
  expect(rateLimitedResponse?.headers["retry-after"]).toBeTruthy();
}

// Runs delivery API checks against PostgreSQL and the real Express application.
describe("project delivery routes", () => {
  beforeAll(ensureRetrySchemaIsReady);
  afterAll(removeDeliveryTestAccounts);

  it("lists, inspects, and replays only the current project's deliveries", checkDeliveryRoutes, 30000);
});
