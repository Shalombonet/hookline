// This script adds reusable demo data without changing existing projects or database volumes.
import bcrypt from "bcrypt";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { config } from "../src/config";
import { pool } from "../src/db/pool";
import {
  encryptEndpointSecret,
  generateEndpointSecret,
} from "../src/services/endpointSecrets";
import { resolveEndpointTarget } from "../src/services/endpointSecurity";

const demoProjectName = "Hookline demo";
const demoEvents = 40;
const demoPasswordExample = "replace-with-a-private-demo-password";

interface DemoEndpoint {
  id: string;
  description: string;
  url: string;
}

interface DemoDeliveryState {
  status: "pending" | "succeeded" | "failed";
  statusCodes: number[];
  nextAttemptAt: Date;
}

// Checks that demo seeding is permitted and the configured demo login is usable.
function validateSeedSettings(): void {
  if (config.NODE_ENV === "production" && !config.ALLOW_SEED) {
    throw new Error("Production seeding is disabled; explicitly set ALLOW_SEED=true for one command.");
  }
  if (!config.ENABLE_DEMO_RECEIVER) {
    throw new Error("Set ENABLE_DEMO_RECEIVER=true before seeding demo endpoints.");
  }
  if (config.NODE_ENV !== "production" && !config.ALLOW_LOCAL_ENDPOINTS) {
    throw new Error("Set ALLOW_LOCAL_ENDPOINTS=true in development for the local demo receiver.");
  }
  if (
    config.DEMO_PASSWORD === demoPasswordExample ||
    Buffer.byteLength(config.DEMO_PASSWORD, "utf8") < 12 ||
    Buffer.byteLength(config.DEMO_PASSWORD, "utf8") > 72
  ) {
    throw new Error("Set DEMO_PASSWORD in .env to a private password between 12 and 72 bytes.");
  }
}

// Builds a demo receiver base URL without accepting credentials or URL fragments.
function getDemoReceiverBaseUrl(): string {
  const configuredUrl =
    config.DEMO_RECEIVER_URL ||
    config.RENDER_EXTERNAL_URL ||
    (config.NODE_ENV === "production" ? "" : `http://127.0.0.1:${config.PORT}`);

  if (!configuredUrl) {
    throw new Error("Set DEMO_RECEIVER_URL or RENDER_EXTERNAL_URL before production seeding.");
  }

  let receiverUrl: URL;
  try {
    receiverUrl = new URL(configuredUrl);
  } catch {
    throw new Error("The demo receiver URL is invalid.");
  }

  if (
    receiverUrl.username ||
    receiverUrl.password ||
    receiverUrl.search ||
    receiverUrl.hash ||
    (config.NODE_ENV === "production" && receiverUrl.protocol !== "https:")
  ) {
    throw new Error("The demo receiver URL must be a credential-free HTTPS URL in production.");
  }

  const receiverPath = receiverUrl.pathname.replace(/\/+$/, "");
  const path = receiverPath.endsWith("/demo/receiver")
    ? receiverPath
    : `${receiverPath}/demo/receiver`;
  return `${receiverUrl.origin}${path}`;
}

// Returns the existing demo account or creates it without replacing an existing password.
async function getOrCreateDemoUser(client: PoolClient): Promise<string> {
  const existingUser = await client.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1 FOR UPDATE",
    [config.DEMO_EMAIL],
  );

  if (existingUser.rows[0]) {
    const passwordMatches = await bcrypt.compare(
      config.DEMO_PASSWORD,
      existingUser.rows[0].password_hash,
    );
    if (!passwordMatches) {
      throw new Error("DEMO_EMAIL already belongs to another account; choose a different demo email.");
    }
    return existingUser.rows[0].id;
  }

  const passwordHash = await bcrypt.hash(config.DEMO_PASSWORD, 12);
  const result = await client.query<{ id: string }>(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     RETURNING id`,
    [config.DEMO_EMAIL, passwordHash],
  );
  return result.rows[0].id;
}

// Finds or creates the named demo project for the demo account only.
async function getOrCreateDemoProject(client: PoolClient, userId: string): Promise<string> {
  const existingProject = await client.query<{ id: string }>(
    `SELECT id
     FROM projects
     WHERE user_id = $1 AND name = $2
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE`,
    [userId, demoProjectName],
  );

  if (existingProject.rows[0]) {
    return existingProject.rows[0].id;
  }

  const result = await client.query<{ id: string }>(
    `INSERT INTO projects (user_id, name)
     VALUES ($1, $2)
     RETURNING id`,
    [userId, demoProjectName],
  );
  return result.rows[0].id;
}

// Finds or creates one demo endpoint without revealing or replacing its secret.
async function getOrCreateDemoEndpoint(
  client: PoolClient,
  projectId: string,
  baseUrl: string,
  description: string,
  mode: "success" | "fail",
): Promise<DemoEndpoint> {
  const existingEndpoint = await client.query<DemoEndpoint>(
    `SELECT id, description, url
     FROM endpoints
     WHERE project_id = $1 AND description = $2
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE`,
    [projectId, description],
  );

  if (existingEndpoint.rows[0]) {
    return existingEndpoint.rows[0];
  }

  const endpointId = randomUUID();
  const endpointUrl = `${baseUrl}/${endpointId}/${mode}`;
  await resolveEndpointTarget(endpointUrl);
  const encryptedSecret = encryptEndpointSecret(generateEndpointSecret());
  const result = await client.query<DemoEndpoint>(
    `INSERT INTO endpoints (id, project_id, url, description, event_types, secret_encrypted)
     VALUES ($1, $2, $3, $4, '{}', $5)
     RETURNING id, description, url`,
    [endpointId, projectId, endpointUrl, description, encryptedSecret],
  );
  return result.rows[0];
}

// Returns the historical delivery state used to make the seeded dashboard useful.
function getDemoDeliveryState(
  eventNumber: number,
  isRetryEndpoint: boolean,
): DemoDeliveryState {
  const now = new Date();
  if (!isRetryEndpoint) {
    return { status: "succeeded", statusCodes: [200], nextAttemptAt: now };
  }

  const scenario = eventNumber % 4;
  if (scenario === 0) {
    return {
      status: "failed",
      statusCodes: [500, 500, 500, 500, 500, 500],
      nextAttemptAt: now,
    };
  }
  if (scenario === 1) {
    return {
      status: "pending",
      statusCodes: [500],
      nextAttemptAt: new Date(now.getTime() + config.DELIVERY_RETRY_DELAYS_MS[0]),
    };
  }
  if (scenario === 3) {
    return { status: "succeeded", statusCodes: [500, 200], nextAttemptAt: now };
  }
  return { status: "succeeded", statusCodes: [200], nextAttemptAt: now };
}

// Inserts one sample delivery and its attempt history when they do not already exist.
async function addDemoDelivery(
  client: PoolClient,
  eventId: string,
  endpointId: string,
  eventNumber: number,
  isRetryEndpoint: boolean,
): Promise<void> {
  const existingDelivery = await client.query<{ id: string }>(
    "SELECT id FROM deliveries WHERE event_id = $1 AND endpoint_id = $2",
    [eventId, endpointId],
  );
  if (existingDelivery.rows[0]) {
    return;
  }

  const state = getDemoDeliveryState(eventNumber, isRetryEndpoint);
  const attemptCount = state.statusCodes.length;
  const lastStatusCode = state.statusCodes[attemptCount - 1];
  const lastError = lastStatusCode === 500 ? "HTTP 500: demo receiver was failing" : null;
  const delivery = await client.query<{ id: string }>(
    `INSERT INTO deliveries
       (event_id, endpoint_id, status, attempt_count, next_attempt_at, last_status_code, last_error)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      eventId,
      endpointId,
      state.status,
      attemptCount,
      state.nextAttemptAt,
      lastStatusCode,
      lastError,
    ],
  );

  for (let index = 0; index < state.statusCodes.length; index += 1) {
    const statusCode = state.statusCodes[index];
    const isFailure = statusCode >= 500;
    await client.query(
      `INSERT INTO delivery_attempts
         (delivery_id, attempt_number, replay_number, started_at, duration_ms, status_code, response_snippet, error)
       VALUES ($1, $2, 0, $3, 35, $4, $5, $6)`,
      [
        delivery.rows[0].id,
        index + 1,
        new Date(Date.now() - (state.statusCodes.length - index) * 60_000),
        statusCode,
        isFailure ? "The demo receiver was temporarily failing." : "The signed demo webhook was accepted.",
        isFailure ? "HTTP 500" : null,
      ],
    );
  }
}

// Creates forty idempotent events and their two project-owned demo deliveries.
async function addDemoEvents(
  client: PoolClient,
  projectId: string,
  successEndpoint: DemoEndpoint,
  retryEndpoint: DemoEndpoint,
): Promise<void> {
  for (let eventNumber = 1; eventNumber <= demoEvents; eventNumber += 1) {
    const idempotencyKey = `hookline-demo-event-${eventNumber}`;
    const eventType = eventNumber % 2 === 0 ? "task.completed" : "invoice.paid";
    const payload = JSON.stringify({ demo: true, sequence: eventNumber });
    const insertedEvent = await client.query<{ id: string }>(
      `INSERT INTO events (project_id, type, payload, idempotency_key)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (project_id, idempotency_key)
         WHERE idempotency_key IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [projectId, eventType, payload, idempotencyKey],
    );
    let eventId = insertedEvent.rows[0]?.id;

    if (!eventId) {
      const existingEvent = await client.query<{ id: string }>(
        "SELECT id FROM events WHERE project_id = $1 AND idempotency_key = $2",
        [projectId, idempotencyKey],
      );
      eventId = existingEvent.rows[0]?.id;
    }

    if (!eventId) {
      throw new Error("A demo event could not be created or loaded.");
    }

    await addDemoDelivery(client, eventId, successEndpoint.id, eventNumber, false);
    await addDemoDelivery(client, eventId, retryEndpoint.id, eventNumber, true);
  }
}

// Seeds the account, project, two endpoints, and forty representative event histories.
async function seedDemoData(): Promise<{ projectId: string }> {
  validateSeedSettings();
  const baseUrl = getDemoReceiverBaseUrl();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const userId = await getOrCreateDemoUser(client);
    const projectId = await getOrCreateDemoProject(client, userId);
    const successEndpoint = await getOrCreateDemoEndpoint(
      client,
      projectId,
      baseUrl,
      "Demo receiver",
      "success",
    );
    const retryEndpoint = await getOrCreateDemoEndpoint(
      client,
      projectId,
      baseUrl,
      "Retry and failure demo",
      "fail",
    );
    await addDemoEvents(client, projectId, successEndpoint, retryEndpoint);
    await client.query("COMMIT");
    return { projectId };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Runs the seed, closes the pool, and prints only the demo email and project identifier.
async function main(): Promise<void> {
  try {
    const result = await seedDemoData();
    process.stdout.write(`Demo account email: ${config.DEMO_EMAIL}\n`);
    process.stdout.write(`Seeded ${demoEvents} demo events in project ${result.projectId}.\n`);
  } finally {
    await pool.end();
  }
}

// Reports a safe error message without dumping database connection details.
function reportSeedFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : "Unexpected seeding error";
  process.stderr.write(`Demo seed failed: ${message}\n`);
  process.exitCode = 1;
}

if (require.main === module) {
  void main().catch(reportSeedFailure);
}
