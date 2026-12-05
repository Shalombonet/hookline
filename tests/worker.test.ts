// This file tests real worker claims and signed deliveries against local HTTP receivers.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../src/config";
import { pool } from "../src/db/pool";
import { encryptEndpointSecret } from "../src/services/endpointSecrets";
import { startDeliveryWorker, type DeliveryWorkerHandle } from "../src/services/delivery";

const signingSecret = `whsec_${randomBytes(32).toString("base64url")}`;
const testEmails: string[] = [];
const receivedRequests: ReceivedRequest[] = [];
let receiver: Server;
let receiverBaseUrl: string;

interface ReceivedRequest {
  path: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  signatureIsValid: boolean;
}

interface DeliveryFixture {
  projectId: string;
  endpointId: string;
  eventId: string;
  deliveryId: string;
}

interface AttemptRow {
  attempt_number: number;
  duration_ms: number;
  status_code: number | null;
  response_snippet: string | null;
  error: string | null;
}

// Confirms that the Stage 2 schema is present before database-backed worker tests run.
async function ensureSchemaIsReady(): Promise<void> {
  const result = await pool.query<{ name: string }>(
    "SELECT name FROM migrations WHERE name = $1",
    ["001_initial_schema.sql"],
  );
  expect(result.rows).toHaveLength(1);
}

// Compares a receiver's signature with the exact timestamp and raw body bytes.
function verifySignature(
  headers: IncomingHttpHeaders,
  rawBody: Buffer,
  secret: string,
): boolean {
  const timestamp = headers["webhook-timestamp"];
  const signature = headers["webhook-signature"];

  if (
    typeof timestamp !== "string" ||
    typeof signature !== "string" ||
    !/^v1=[0-9a-f]{64}$/.test(signature)
  ) {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.`, "utf8")
    .update(rawBody)
    .digest();
  const received = Buffer.from(signature.slice(3), "hex");

  return received.length === expected.length && timingSafeEqual(received, expected);
}

// Reads the local fake receiver's complete request body for signature verification.
async function readFakeRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

// Handles one test receiver request, records its signature result, and chooses a response.
async function handleFakeReceiverRequest(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const rawBody = await readFakeRequestBody(request);
  receivedRequests.push({
    path: request.url ?? "/",
    headers: request.headers,
    rawBody: rawBody.toString("utf8"),
    signatureIsValid: verifySignature(request.headers, rawBody, signingSecret),
  });

  if (request.url === "/hang") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.flushHeaders();
    return;
  }

  if (request.url === "/redirect") {
    response.writeHead(302, { Location: "/ok" });
    response.end("redirect response");
    return;
  }

  if (request.url === "/slow") {
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end("slow receiver response");
    }, 300);
    return;
  }

  if (request.url === "/server-error") {
    response.writeHead(500, { "Content-Type": "text/plain" });
    response.end("test receiver returned 500");
    return;
  }

  if (request.url === "/gone") {
    response.writeHead(410, { "Content-Type": "text/plain" });
    response.end("endpoint is gone");
    return;
  }

  response.writeHead(200, { "Content-Type": "text/plain" });
  response.end("receiver accepted the event");
}

// Starts the fake HTTP receiver on an available loopback port.
async function startFakeReceiver(): Promise<void> {
  receiver = createServer((request, response) => {
    void handleFakeReceiverRequest(request, response).catch(() => {
      response.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    receiver.once("error", reject);
    receiver.listen(0, "127.0.0.1", () => {
      receiver.off("error", reject);
      resolve();
    });
  });

  const address = receiver.address();

  if (!address || typeof address === "string") {
    throw new Error("The fake receiver did not get a TCP port");
  }

  receiverBaseUrl = `http://127.0.0.1:${address.port}`;
}

// Closes the fake receiver and removes test owners and their dependent database rows.
async function closeTestResources(): Promise<void> {
  if (receiver) {
    receiver.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      receiver.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  if (testEmails.length > 0) {
    await pool.query("DELETE FROM users WHERE email = ANY($1::text[])", [testEmails]);
  }

  await pool.end();
}

// Creates a test owner and project that workers can safely target.
async function createProjectFixture(email = `worker-${randomUUID()}@hookline.test`): Promise<string> {
  testEmails.push(email);
  const user = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id",
    [email, "test-password-hash"],
  );
  const project = await pool.query<{ id: string }>(
    "INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING id",
    [user.rows[0].id, "Worker test project"],
  );

  return project.rows[0].id;
}

// Creates an endpoint, event, and immediately due delivery for one test project.
async function createDeliveryFixture(
  endpointUrl: string,
  projectId?: string,
): Promise<DeliveryFixture> {
  const scopedProjectId = projectId ?? await createProjectFixture();
  const endpoint = await pool.query<{ id: string }>(
    `INSERT INTO endpoints (project_id, url, secret_encrypted)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [scopedProjectId, endpointUrl, encryptEndpointSecret(signingSecret)],
  );
  const event = await pool.query<{ id: string }>(
    `INSERT INTO events (project_id, type, payload)
     VALUES ($1, $2, $3::jsonb)
     RETURNING id`,
    [scopedProjectId, "worker.test", JSON.stringify({ test_id: randomUUID() })],
  );
  const delivery = await pool.query<{ id: string }>(
    `INSERT INTO deliveries (event_id, endpoint_id, status, next_attempt_at)
     VALUES ($1, $2, 'pending', now())
     RETURNING id`,
    [event.rows[0].id, endpoint.rows[0].id],
  );

  return {
    projectId: scopedProjectId,
    endpointId: endpoint.rows[0].id,
    eventId: event.rows[0].id,
    deliveryId: delivery.rows[0].id,
  };
}

// Waits until a delivery reaches its expected status or the worker test times out.
async function waitForDeliveryStatus(
  deliveryIds: string[],
  expectedStatus: "succeeded" | "failed",
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const result = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM deliveries WHERE id = ANY($1::uuid[])",
      [deliveryIds],
    );

    if (
      result.rows.length === deliveryIds.length &&
      result.rows.every((delivery) => delivery.status === expectedStatus)
    ) {
      return;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Deliveries did not reach status ${expectedStatus} in time`);
}

// Waits until the fake receiver has accepted the expected number of requests to a path.
async function waitForReceiverRequests(path: string, count: number): Promise<void> {
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    if (receivedRequests.filter((received) => received.path === path).length >= count) {
      return;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`The fake receiver did not receive ${count} request(s) at ${path}`);
}

// Waits until a real worker has recorded the requested attempt count.
async function waitForAttemptCount(deliveryId: string, attemptCount: number): Promise<void> {
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    const result = await pool.query<{ attempt_count: string }>(
      `SELECT count(*) AS attempt_count
       FROM delivery_attempts
       WHERE delivery_id = $1 AND replay_number = 0`,
      [deliveryId],
    );
    if (Number(result.rows[0].attempt_count) >= attemptCount) {
      return;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`Delivery ${deliveryId} did not record ${attemptCount} attempt(s) in time`);
}

// Loads exactly one attempt row for a delivery.
async function getAttempt(deliveryId: string): Promise<AttemptRow> {
  const result = await pool.query<AttemptRow>(
    `SELECT attempt_number, duration_ms, status_code, response_snippet, error
     FROM delivery_attempts
     WHERE delivery_id = $1 AND replay_number = 0
     ORDER BY attempt_number
     LIMIT 1`,
    [deliveryId],
  );

  expect(result.rows).toHaveLength(1);
  return result.rows[0];
}

// Reserves and releases a loopback port to make a connection-refused URL.
async function getClosedPort(): Promise<number> {
  const temporaryServer = createServer();

  await new Promise<void>((resolve, reject) => {
    temporaryServer.once("error", reject);
    temporaryServer.listen(0, "127.0.0.1", () => {
      temporaryServer.off("error", reject);
      resolve();
    });
  });

  const address = temporaryServer.address();

  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a port for the refused-connection test");
  }

  const port = address.port;
  await new Promise<void>((resolve, reject) => {
    temporaryServer.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });

  return port;
}

// Stops a worker during test cleanup and lets its current batch finish.
async function stopWorkers(workers: DeliveryWorkerHandle[]): Promise<void> {
  await Promise.all(workers.map((worker) => worker.stop()));
}

// Tests delivery signing, failure recording, locking, stale recovery, and graceful stop.
describe("delivery worker", () => {
  beforeAll(async () => {
    await ensureSchemaIsReady();
    await startFakeReceiver();
  });

  afterAll(closeTestResources);

  it("sends a signed event that passes the documented raw-body verifier", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/ok`);
    const worker = startDeliveryWorker({ projectId: fixture.projectId });

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "succeeded");
      const received = receivedRequests.find(
        (candidate) => candidate.headers["webhook-id"] === fixture.eventId,
      );
      const attempt = await getAttempt(fixture.deliveryId);

      expect(received).toBeDefined();
      expect(received?.signatureIsValid).toBe(true);
      expect(received?.headers["user-agent"]).toBe("Hookline/1.0");
      expect(received?.headers["webhook-id"]).toBe(fixture.eventId);
      expect(received?.headers["content-type"]).toContain("application/json");
      expect(JSON.parse(received?.rawBody ?? "{}")).toMatchObject({
        id: fixture.eventId,
        type: "worker.test",
        data: { test_id: expect.any(String) },
      });
      expect(attempt.attempt_number).toBe(1);
      expect(attempt.status_code).toBe(200);
      expect(attempt.response_snippet).toBe("receiver accepted the event");
      expect(attempt.error).toBeNull();
    } finally {
      await worker.stop();
    }
  });

  it("records HTTP errors, timeout, refused connection, and redirects as failures", async () => {
    const closedPort = await getClosedPort();
    const projectId = await createProjectFixture();
    const fixtures = await Promise.all([
      createDeliveryFixture(`${receiverBaseUrl}/server-error`, projectId),
      createDeliveryFixture(`${receiverBaseUrl}/hang`, projectId),
      createDeliveryFixture(`http://127.0.0.1:${closedPort}/refused`, projectId),
      createDeliveryFixture(`${receiverBaseUrl}/redirect`, projectId),
    ]);
    const worker = startDeliveryWorker({ projectId, retryDelaysMs: [] });

    try {
      await waitForDeliveryStatus(
        fixtures.map((fixture) => fixture.deliveryId),
        "failed",
      );

      const attempts = await Promise.all(
        fixtures.map((fixture) => getAttempt(fixture.deliveryId)),
      );

      expect(attempts.map((attempt) => attempt.status_code)).toEqual([500, 200, null, 302]);
      expect(attempts[0].error).toContain("HTTP 500");
      expect(attempts[0].response_snippet).toBe("test receiver returned 500");
      expect(attempts[1].error?.toLowerCase()).toMatch(/timed out|timeout|abort/);
      expect(attempts[2].error).toBeTruthy();
      expect(attempts[3].error).toBe("HTTP 302");
      expect(attempts[3].response_snippet).toBe("redirect response");
      expect(attempts.every((attempt) => attempt.attempt_number === 1)).toBe(true);
      expect(attempts.every((attempt) => attempt.duration_ms >= 0)).toBe(true);
      expect(
        attempts.every(
          (attempt) =>
            attempt.response_snippet === null ||
            Buffer.byteLength(attempt.response_snippet, "utf8") <= 1024,
        ),
      ).toBe(true);
      expect(
        receivedRequests.filter((candidate) => candidate.path === "/ok").length,
      ).toBe(1);
    } finally {
      await worker.stop();
    }
  }, 30_000);

  it("schedules a real non-demo HTTP 500 response for retry with the configured backoff", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/server-error`);
    const worker = startDeliveryWorker({
      projectId: fixture.projectId,
      retryDelaysMs: [30 * 60 * 1000],
    });

    try {
      await waitForAttemptCount(fixture.deliveryId, 1);
      const delivery = await pool.query<{
        status: string;
        attempt_count: number;
        last_status_code: number;
        next_attempt_at: Date;
      }>(
        `SELECT status, attempt_count, last_status_code, next_attempt_at
         FROM deliveries
         WHERE id = $1 AND event_id = $2`,
        [fixture.deliveryId, fixture.eventId],
      );
      const attempt = await getAttempt(fixture.deliveryId);
      const retryDelayMs = new Date(delivery.rows[0].next_attempt_at).getTime() - Date.now();

      expect(delivery.rows[0].status).toBe("pending");
      expect(delivery.rows[0].attempt_count).toBe(1);
      expect(delivery.rows[0].last_status_code).toBe(500);
      expect(retryDelayMs).toBeGreaterThan(24 * 60 * 1000 - 5000);
      expect(retryDelayMs).toBeLessThan(36 * 60 * 1000 + 5000);
      expect(attempt.response_snippet).toBe("test receiver returned 500");
      expect(attempt.error).toBe("HTTP 500");
    } finally {
      await worker.stop();
    }
  });

  it("retries failures with backoff and eventually marks them failed", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/server-error`);
    const worker = startDeliveryWorker({ projectId: fixture.projectId, retryDelaysMs: [20, 20] });

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "failed");
      const attempts = await pool.query<AttemptRow>(
        `SELECT attempt_number, duration_ms, status_code, response_snippet, error
         FROM delivery_attempts
         WHERE delivery_id = $1 AND replay_number = 0
         ORDER BY attempt_number`,
        [fixture.deliveryId],
      );

      expect(attempts.rows).toHaveLength(3);
      expect(attempts.rows.map((attempt) => attempt.attempt_number)).toEqual([1, 2, 3]);
      expect(attempts.rows.every((attempt) => attempt.status_code === 500)).toBe(true);
      expect(receivedRequests.filter((received) => received.path === "/server-error").length)
        .toBeGreaterThanOrEqual(3);
    } finally {
      await worker.stop();
    }
  });

  it("disables an endpoint after a 410 Gone response", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/gone`);
    const worker = startDeliveryWorker({ projectId: fixture.projectId, retryDelaysMs: [] });

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "failed");
      const endpoint = await pool.query<{ enabled: boolean }>(
        "SELECT enabled FROM endpoints WHERE id = $1 AND project_id = $2",
        [fixture.endpointId, fixture.projectId],
      );

      expect(endpoint.rows[0].enabled).toBe(false);
      expect((await getAttempt(fixture.deliveryId)).status_code).toBe(410);
    } finally {
      await worker.stop();
    }
  });

  it("rejects a private endpoint address again immediately before delivery", async () => {
    const fixture = await createDeliveryFixture("http://10.0.0.8/private");
    const worker = startDeliveryWorker({ projectId: fixture.projectId, retryDelaysMs: [] });

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "failed");
      const attempt = await getAttempt(fixture.deliveryId);

      expect(attempt.status_code).toBeNull();
      expect(attempt.error).toContain("private, reserved, or non-public");
      expect(receivedRequests.some((received) => received.headers["webhook-id"] === fixture.eventId))
        .toBe(false);
    } finally {
      await worker.stop();
    }
  });

  it("does not claim or send a pre-existing demo delivery to an external URL", async () => {
    const previousDemoEmail = config.DEMO_EMAIL;
    const demoEmail = `demo-worker-${randomUUID()}@hookline.test`;
    config.DEMO_EMAIL = demoEmail;
    let worker: DeliveryWorkerHandle | undefined;

    try {
      const projectId = await createProjectFixture(demoEmail);
      const fixture = await createDeliveryFixture(`${receiverBaseUrl}/blocked-demo`, projectId);
      worker = startDeliveryWorker({ projectId });
      await new Promise<void>((resolve) => setTimeout(resolve, 1200));
      const delivery = await pool.query<{ status: string; attempt_count: number }>(
        "SELECT status, attempt_count FROM deliveries WHERE id = $1",
        [fixture.deliveryId],
      );

      expect(delivery.rows[0]).toEqual({ status: "pending", attempt_count: 0 });
      expect(
        receivedRequests.some(
          (received) => received.headers["webhook-id"] === fixture.eventId,
        ),
      ).toBe(false);
    } finally {
      await worker?.stop();
      config.DEMO_EMAIL = previousDemoEmail;
    }
  });

  it("lets two workers claim one delivery without sending it twice", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/two-workers`);
    const workers = [
      startDeliveryWorker({ projectId: fixture.projectId }),
      startDeliveryWorker({ projectId: fixture.projectId }),
    ];

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "succeeded");
      await waitForReceiverRequests("/two-workers", 1);
      expect(receivedRequests.filter((candidate) => candidate.path === "/two-workers")).toHaveLength(1);
    } finally {
      await stopWorkers(workers);
    }
  });

  it("reclaims a processing delivery whose lock is older than two minutes", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/stale-lock`);
    await pool.query(
      `UPDATE deliveries
       SET status = 'processing', locked_at = now() - interval '3 minutes'
       WHERE id = $1 AND event_id = $2`,
      [fixture.deliveryId, fixture.eventId],
    );
    const worker = startDeliveryWorker({ projectId: fixture.projectId });

    try {
      await waitForDeliveryStatus([fixture.deliveryId], "succeeded");
      expect((await getAttempt(fixture.deliveryId)).status_code).toBe(200);
    } finally {
      await worker.stop();
    }
  });

  it("finishes an in-flight delivery before the worker stop promise resolves", async () => {
    const fixture = await createDeliveryFixture(`${receiverBaseUrl}/slow`);
    const worker = startDeliveryWorker({ projectId: fixture.projectId });

    try {
      await waitForReceiverRequests("/slow", 1);
      await worker.stop();
      const delivery = await pool.query<{ status: string }>(
        "SELECT status FROM deliveries WHERE id = $1 AND event_id = $2",
        [fixture.deliveryId, fixture.eventId],
      );

      expect(delivery.rows[0].status).toBe("succeeded");
      expect((await getAttempt(fixture.deliveryId)).status_code).toBe(200);
    } finally {
      await worker.stop();
    }
  });
});
