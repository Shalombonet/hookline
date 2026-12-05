// This file verifies endpoint secret handling, event fan-out, idempotency, and tenant isolation.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { config } from "../src/config";
import { pool } from "../src/db/pool";
import {
  decryptEndpointSecret,
  encryptEndpointSecret,
} from "../src/services/endpointSecrets";

const app = createApp();
const testEmails: string[] = [];

// Confirms that the Stage 2 schema is present before database-backed API tests run.
async function ensureSchemaIsReady(): Promise<void> {
  const result = await pool.query<{ name: string }>(
    "SELECT name FROM migrations WHERE name = $1",
    ["001_initial_schema.sql"],
  );
  expect(result.rows).toHaveLength(1);
}

// Removes only the temporary test accounts and closes the database pool.
async function removeTestAccounts(): Promise<void> {
  if (testEmails.length > 0) {
    await pool.query("DELETE FROM users WHERE email = ANY($1::text[])", [testEmails]);
  }

  await pool.end();
}

// Creates one cookie-authenticated endpoint with the required CSRF header.
function createCookieEndpoint(
  owner: ReturnType<typeof request.agent>,
  projectId: string,
  body: object,
): ReturnType<ReturnType<typeof request.agent>["post"]> {
  return owner
    .post("/v1/endpoints")
    .set("X-Project-Id", projectId)
    .set("X-Requested-With", "hookline")
    .send(body);
}

// Sends a project event using a machine API key without a browser CSRF header.
function sendMachineEvent(
  apiKey: string,
  type: string,
  data: Record<string, unknown>,
  idempotencyKey?: string,
): ReturnType<ReturnType<typeof request>["post"]> {
  const eventRequest = request(app)
    .post("/v1/events")
    .set("Authorization", `Bearer ${apiKey}`)
    .send({ type, data });

  return idempotencyKey
    ? eventRequest.set("Idempotency-Key", idempotencyKey)
    : eventRequest;
}

// Runs the full Stage 4 flow and verifies database-backed isolation and idempotency.
async function verifyEndpointAndEventBehavior(): Promise<void> {
  const ownerA = request.agent(app);
  const ownerB = request.agent(app);
  const emailA = `stage4-a-${randomUUID()}@hookline.test`;
  const emailB = `stage4-b-${randomUUID()}@hookline.test`;
  const password = "Long-enough-password-123!";
  testEmails.push(emailA, emailB);

  expect((await ownerA.post("/auth/register").send({ email: emailA, password })).status).toBe(201);
  expect((await ownerB.post("/auth/register").send({ email: emailB, password })).status).toBe(201);

  const projectAResponse = await ownerA
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Stage 4 project A" });
  const projectBResponse = await ownerB
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Stage 4 project B" });
  const projectAId = projectAResponse.body.project.id as string;
  const projectBId = projectBResponse.body.project.id as string;
  expect(projectAResponse.status).toBe(201);
  expect(projectBResponse.status).toBe(201);

  const projectBKeyResponse = await ownerB
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Stage 4 project B machine key" });
  expect(projectBKeyResponse.status).toBe(201);
  const projectBKey = projectBKeyResponse.body.api_key.key as string;

  const endpointBResponse = await createCookieEndpoint(ownerB, projectBId, {
    url: "http://127.0.0.1:8080/webhooks",
    description: "Owner B endpoint",
    event_types: ["task.completed"],
  });
  expect(endpointBResponse.status).toBe(201);
  const endpointB = endpointBResponse.body.endpoint as { id: string };
  const secretB = endpointBResponse.body.secret as string;
  expect(secretB).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  expect(endpointBResponse.body).not.toHaveProperty("secret_encrypted");

  const storedSecretB = await pool.query<{ secret_encrypted: string }>(
    "SELECT secret_encrypted FROM endpoints WHERE id = $1 AND project_id = $2",
    [endpointB.id, projectBId],
  );
  expect(storedSecretB.rows[0].secret_encrypted).not.toBe(secretB);
  expect(decryptEndpointSecret(storedSecretB.rows[0].secret_encrypted)).toBe(secretB);
  const foreignProjectEndpointCreate = await createCookieEndpoint(ownerA, projectBId, {
    url: "http://127.0.0.1:8080/foreign-project",
  });
  expect(foreignProjectEndpointCreate.status).toBe(404);

  const listBResponse = await ownerB
    .get("/v1/endpoints")
    .set("X-Project-Id", projectBId);
  const getBResponse = await ownerB
    .get(`/v1/endpoints/${endpointB.id}`)
    .set("X-Project-Id", projectBId);
  for (const response of [listBResponse, getBResponse]) {
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain(secretB);
    expect(JSON.stringify(response.body)).not.toContain(storedSecretB.rows[0].secret_encrypted);
    expect(JSON.stringify(response.body)).not.toContain("secret_encrypted");
  }

  const endpointFromApiKey = await request(app)
    .post("/v1/endpoints")
    .set("Authorization", `Bearer ${projectBKey}`)
    .send({ url: "http://127.0.0.1:8080/machine", event_types: [] });
  expect(endpointFromApiKey.status).toBe(201);

  const rotated = await ownerB
    .post(`/v1/endpoints/${endpointB.id}/rotate-secret`)
    .set("X-Project-Id", projectBId)
    .set("X-Requested-With", "hookline");
  expect(rotated.status).toBe(200);
  expect(rotated.body.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  expect(rotated.body.secret).not.toBe(secretB);
  const rotatedStoredSecret = await pool.query<{ secret_encrypted: string }>(
    "SELECT secret_encrypted FROM endpoints WHERE id = $1 AND project_id = $2",
    [endpointB.id, projectBId],
  );
  expect(rotatedStoredSecret.rows[0].secret_encrypted).not.toBe(rotated.body.secret);
  expect(decryptEndpointSecret(rotatedStoredSecret.rows[0].secret_encrypted)).toBe(rotated.body.secret);

  expect(
    (
      await ownerA
        .get(`/v1/endpoints/${endpointB.id}`)
        .set("X-Project-Id", projectAId)
    ).status,
  ).toBe(404);
  expect(
    (
      await ownerA
        .patch(`/v1/endpoints/${endpointB.id}`)
        .set("X-Project-Id", projectAId)
        .set("X-Requested-With", "hookline")
        .send({ enabled: false })
    ).status,
  ).toBe(404);
  expect(
    (
      await ownerA
        .delete(`/v1/endpoints/${endpointB.id}`)
        .set("X-Project-Id", projectAId)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(404);
  expect(
    (
      await ownerA
        .post(`/v1/endpoints/${endpointB.id}/rotate-secret`)
        .set("X-Project-Id", projectAId)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(404);

  const eventB = await sendMachineEvent(projectBKey, "task.completed", { secret: "not logged" });
  expect(eventB.status).toBe(202);
  const eventBId = eventB.body.event_id as string;
  expect(
    (
      await ownerA
        .get(`/v1/events/${eventBId}`)
        .set("X-Project-Id", projectAId)
    ).status,
  ).toBe(404);
  expect(
    (
      await ownerA
        .get("/v1/events")
        .set("X-Project-Id", projectBId)
    ).status,
  ).toBe(404);

  const csrfRejected = await ownerA
    .post("/v1/events")
    .set("X-Project-Id", projectAId)
    .send({ type: "task.completed", data: {} });
  expect(csrfRejected.status).toBe(403);
  const foreignEventCreate = await ownerA
    .post("/v1/events")
    .set("X-Project-Id", projectBId)
    .set("X-Requested-With", "hookline")
    .send({ type: "task.completed", data: {} });
  expect(foreignEventCreate.status).toBe(404);

  const invalidUrl = await createCookieEndpoint(ownerA, projectAId, {
    url: "https://user:password@example.net/hook",
  });
  expect(invalidUrl.status).toBe(400);

  const invalidScheme = await createCookieEndpoint(ownerA, projectAId, {
    url: "ftp://example.net/hook",
  });
  expect(invalidScheme.status).toBe(400);

  const privateAddress = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://10.0.0.8/private",
  });
  expect(privateAddress.status).toBe(400);

  const emptyUrl = await createCookieEndpoint(ownerA, projectAId, {
    url: "",
  });
  expect(emptyUrl.status).toBe(400);
  expect(emptyUrl.body.error).toContain("URL");

  const matchingEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/matching",
    event_types: ["task.completed"],
  });
  expect(matchingEndpoint.status).toBe(201);
  const duplicateEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/matching",
    event_types: ["task.failed"],
  });
  expect(duplicateEndpoint.status).toBe(409);
  expect(duplicateEndpoint.body.error).toContain("already registered");

  const updatedEventTypes = await ownerA
    .patch(`/v1/endpoints/${matchingEndpoint.body.endpoint.id}`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({ event_types: ["task.updated", "task.completed"] });
  expect(updatedEventTypes.status).toBe(200);
  expect(updatedEventTypes.body.endpoint.event_types).toEqual(["task.updated", "task.completed"]);
  const disabledEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/disabled",
    event_types: ["task.completed"],
  });
  const disableEndpointResponse = await ownerA
    .patch(`/v1/endpoints/${disabledEndpoint.body.endpoint.id}`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({ enabled: false });
  const nonmatchingEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/nonmatching",
    event_types: ["task.failed"],
  });
  const allEventsEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/all",
    event_types: [],
  });
  const capEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/cap",
  });
  expect([
    matchingEndpoint.status,
    disabledEndpoint.status,
    disableEndpointResponse.status,
    nonmatchingEndpoint.status,
    allEventsEndpoint.status,
    capEndpoint.status,
  ]).toEqual([201, 201, 200, 201, 201, 201]);

  const overCapEndpoint = await createCookieEndpoint(ownerA, projectAId, {
    url: "http://127.0.0.1:8080/over-cap",
  });
  expect(overCapEndpoint.status).toBe(409);
  const projectAEndpoints = await ownerA
    .get("/v1/endpoints")
    .set("X-Project-Id", projectAId);
  expect(projectAEndpoints.status).toBe(200);
  expect(
    projectAEndpoints.body.endpoints.map((endpoint: { id: string }) => endpoint.id),
  ).not.toContain(endpointB.id);

  const patchedEndpoint = await ownerA
    .patch(`/v1/endpoints/${matchingEndpoint.body.endpoint.id}`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({
      url: "http://127.0.0.1:8080/matching-updated",
      description: "Updated endpoint",
      event_types: ["task.completed"],
      enabled: true,
    });
  expect(patchedEndpoint.status).toBe(200);
  expect(patchedEndpoint.body.endpoint.description).toBe("Updated endpoint");
  expect(patchedEndpoint.body.endpoint.enabled).toBe(true);
  const privateAddressUpdate = await ownerA
    .patch(`/v1/endpoints/${matchingEndpoint.body.endpoint.id}`)
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .send({ url: "http://169.254.169.254/latest/meta-data" });
  expect(privateAddressUpdate.status).toBe(400);

  const capEndpointId = capEndpoint.body.endpoint.id as string;
  expect(
    (
      await ownerA
        .delete(`/v1/endpoints/${capEndpointId}`)
        .set("X-Project-Id", projectAId)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(200);
  expect(
    (
      await ownerA
        .get(`/v1/endpoints/${capEndpointId}`)
        .set("X-Project-Id", projectAId)
    ).status,
  ).toBe(404);

  const machineApiKeyResponse = await ownerA
    .post(`/projects/${projectAId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Stage 4 project A machine key" });
  expect(machineApiKeyResponse.status).toBe(201);
  const projectAKey = machineApiKeyResponse.body.api_key.key as string;

  const badType = await sendMachineEvent(projectAKey, "INVALID TYPE", {});
  expect(badType.status).toBe(400);
  const emptyType = await sendMachineEvent(projectAKey, "", {});
  expect(emptyType.status).toBe(400);
  const nonObjectData = await request(app)
    .post("/v1/events")
    .set("Authorization", `Bearer ${projectAKey}`)
    .send({ type: "task.completed", data: [] });
  expect(nonObjectData.status).toBe(400);

  const oversizedPayload = await request(app)
    .post("/v1/events")
    .set("Authorization", `Bearer ${projectAKey}`)
    .send({ type: "task.completed", data: { message: "x".repeat(270 * 1024) } });
  expect(oversizedPayload.status).toBe(413);

  const badIdempotencyKey = await request(app)
    .post("/v1/events")
    .set("Authorization", `Bearer ${projectAKey}`)
    .set("Idempotency-Key", "x".repeat(129))
    .send({ type: "task.completed", data: {} });
  expect(badIdempotencyKey.status).toBe(400);

  const idempotencyKey = `stage4-${randomUUID()}`;
  const firstEventResponse = await ownerA
    .post("/v1/events")
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .set("Idempotency-Key", idempotencyKey)
    .send({ type: "task.completed", data: { task_id: 123 } });
  expect(firstEventResponse.status).toBe(202);
  expect(firstEventResponse.body.deliveries_created).toBe(2);
  const originalEventId = firstEventResponse.body.event_id as string;

  const duplicateEventResponse = await ownerA
    .post("/v1/events")
    .set("X-Project-Id", projectAId)
    .set("X-Requested-With", "hookline")
    .set("Idempotency-Key", idempotencyKey)
    .send({ type: "task.failed", data: { task_id: 999 } });
  expect(duplicateEventResponse.status).toBe(200);
  expect(duplicateEventResponse.body.event_id).toBe(originalEventId);
  expect(duplicateEventResponse.body.event.type).toBe("task.completed");
  expect(duplicateEventResponse.body.event.data).toEqual({ task_id: 123 });
  expect(duplicateEventResponse.body.deliveries_created).toBe(0);

  const originalEventCount = await pool.query<{ count: string }>(
    "SELECT count(*) FROM events WHERE project_id = $1 AND idempotency_key = $2",
    [projectAId, idempotencyKey],
  );
  const originalDeliveryCount = await pool.query<{ count: string }>(
    "SELECT count(*) FROM deliveries WHERE event_id = $1",
    [originalEventId],
  );
  expect(originalEventCount.rows[0].count).toBe("1");
  expect(originalDeliveryCount.rows[0].count).toBe("2");

  const parallelKey = `parallel-${randomUUID()}`;
  const parallelResponses = await Promise.all([
    sendMachineEvent(projectAKey, "task.completed", { task_id: 456 }, parallelKey),
    sendMachineEvent(projectAKey, "task.completed", { task_id: 456 }, parallelKey),
  ]);
  expect(parallelResponses.map((result) => result.status).sort()).toEqual([200, 202]);
  expect(parallelResponses[0].body.event_id).toBe(parallelResponses[1].body.event_id);

  const parallelEventCount = await pool.query<{ count: string }>(
    "SELECT count(*) FROM events WHERE project_id = $1 AND idempotency_key = $2",
    [projectAId, parallelKey],
  );
  const parallelDeliveryCount = await pool.query<{ count: string }>(
    "SELECT count(*) FROM deliveries WHERE event_id = $1",
    [parallelResponses[0].body.event_id],
  );
  expect(parallelEventCount.rows[0].count).toBe("1");
  expect(parallelDeliveryCount.rows[0].count).toBe("2");

  expect((await sendMachineEvent(projectAKey, "task.failed", {})).status).toBe(202);
  const eventList = await request(app)
    .get("/v1/events?page=1&limit=1&type=task.completed")
    .set("Authorization", `Bearer ${projectAKey}`);
  expect(eventList.status).toBe(200);
  expect(eventList.body.events).toHaveLength(1);
  expect(eventList.body.pagination).toMatchObject({ page: 1, limit: 1 });
  expect(eventList.body.pagination.total).toBeGreaterThanOrEqual(1);
  expect(eventList.body.available_types).toEqual(["task.completed", "task.failed"]);
  const allProjectAEvents = await request(app)
    .get("/v1/events?limit=100")
    .set("Authorization", `Bearer ${projectAKey}`);
  expect(
    allProjectAEvents.body.events.map((event: { id: string }) => event.id),
  ).not.toContain(eventBId);

  const eventDetails = await ownerA
    .get(`/v1/events/${originalEventId}`)
    .set("X-Project-Id", projectAId);
  expect(eventDetails.status).toBe(200);
  expect(eventDetails.body.event.id).toBe(originalEventId);
  expect(eventDetails.body.event.data).toEqual({ task_id: 123 });
  expect(eventDetails.body.deliveries).toHaveLength(2);
  expect(eventDetails.body.deliveries[0]).toHaveProperty("endpoint_id");
  expect(eventDetails.body.deliveries[0]).toHaveProperty("attempt_count");
  expect(eventDetails.body.deliveries[0]).not.toHaveProperty("response_snippet");

  const matchingEndpointId = patchedEndpoint.body.endpoint.id as string;
  const emptyEndpointId = allEventsEndpoint.body.endpoint.id as string;
  const deliveredEndpointIds = eventDetails.body.deliveries.map(
    (delivery: { endpoint_id: string }) => delivery.endpoint_id,
  );
  expect(deliveredEndpointIds).toContain(matchingEndpointId);
  expect(deliveredEndpointIds).toContain(emptyEndpointId);
  expect(deliveredEndpointIds).not.toContain(disabledEndpoint.body.endpoint.id);
  expect(deliveredEndpointIds).not.toContain(nonmatchingEndpoint.body.endpoint.id);

  const eventFromOtherProject = await ownerA
    .get(`/v1/events/${eventBId}`)
    .set("X-Project-Id", projectAId);
  expect(eventFromOtherProject.status).toBe(404);
}

// Ensures demo account routes and event intake cannot target legacy external endpoints.
async function verifyDemoEndpointRestrictions(): Promise<void> {
  const previousDemoEmail = config.DEMO_EMAIL;
  const email = `demo-restriction-${randomUUID()}@hookline.test`;
  const owner = request.agent(app);
  const password = "Long-enough-password-123!";
  config.DEMO_EMAIL = email;
  testEmails.push(email);

  try {
    const registration = await owner.post("/auth/register").send({ email, password });
    expect(registration.status).toBe(201);
    expect(registration.body.user.is_demo_account).toBe(true);

    const projectResponse = await owner
      .post("/projects")
      .set("X-Requested-With", "hookline")
      .send({ name: "Demo restrictions project" });
    const projectId = projectResponse.body.project.id as string;
    expect(projectResponse.status).toBe(201);

    const keyResponse = await owner
      .post(`/projects/${projectId}/api-keys`)
      .set("X-Requested-With", "hookline")
      .send({ name: "Demo restrictions key" });
    expect(keyResponse.status).toBe(201);
    const apiKey = keyResponse.body.api_key.key as string;

    const endpointCreate = await request(app)
      .post("/v1/endpoints")
      .set("Authorization", `Bearer ${apiKey}`)
      .set("X-Project-Id", projectId)
      .send({ url: "https://example.com/webhooks" });
    expect(endpointCreate.status).toBe(403);

    const legacyEndpoint = await pool.query<{ id: string }>(
      `INSERT INTO endpoints (project_id, url, secret_encrypted)
       VALUES ($1, 'https://example.com/webhooks', $2)
       RETURNING id`,
      [projectId, encryptEndpointSecret("whsec_demo_test_secret")],
    );
    const endpointId = legacyEndpoint.rows[0].id;

    const updateResponse = await owner
      .patch(`/v1/endpoints/${endpointId}`)
      .set("X-Project-Id", projectId)
      .set("X-Requested-With", "hookline")
      .send({ enabled: true });
    const testResponse = await owner
      .post(`/v1/endpoints/${endpointId}/test`)
      .set("X-Project-Id", projectId)
      .set("X-Requested-With", "hookline");
    const legacyEvent = await pool.query<{ id: string }>(
      `INSERT INTO events (project_id, type, payload)
       VALUES ($1, 'legacy.demo', '{}'::jsonb)
       RETURNING id`,
      [projectId],
    );
    const legacyDelivery = await pool.query<{ id: string }>(
      `INSERT INTO deliveries (event_id, endpoint_id, status, next_attempt_at)
       VALUES ($1, $2, 'failed', now())
       RETURNING id`,
      [legacyEvent.rows[0].id, endpointId],
    );
    const replayResponse = await owner
      .post(`/v1/deliveries/${legacyDelivery.rows[0].id}/replay`)
      .set("X-Project-Id", projectId)
      .set("X-Requested-With", "hookline");
    expect(updateResponse.status).toBe(403);
    expect(testResponse.status).toBe(403);
    expect(replayResponse.status).toBe(403);

    const eventResponse = await sendMachineEvent(apiKey, "task.completed", {});
    expect(eventResponse.status).toBe(202);
    expect(eventResponse.body.deliveries_created).toBe(0);
    const deliveries = await pool.query<{ count: string }>(
      "SELECT count(*) FROM deliveries WHERE endpoint_id = $1 AND event_id = $2",
      [endpointId, eventResponse.body.event_id],
    );
    expect(deliveries.rows[0].count).toBe("0");
  } finally {
    config.DEMO_EMAIL = previousDemoEmail;
  }
}

// Checks endpoint secret handling, CSRF, event delivery fan-out, and tenant isolation.
describe("versioned endpoints and event intake", () => {
  beforeAll(ensureSchemaIsReady);
  afterAll(removeTestAccounts);

  it("keeps endpoint secrets private and creates events safely", verifyEndpointAndEventBehavior);
  it("blocks demo accounts from creating or delivering to external endpoints", verifyDemoEndpointRestrictions);
});
