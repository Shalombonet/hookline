// This file claims due deliveries and sends signed webhook requests.
import { createHmac } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import pino from "pino";
import { config } from "../config";
import { pool } from "../db/pool";
import { decryptEndpointSecret } from "./endpointSecrets";
import { resolveEndpointTarget } from "./endpointSecurity";

const logger = pino({ level: config.NODE_ENV === "test" ? "silent" : "info" });
const pollIntervalMs = 1000;
const requestTimeoutMs = 10_000;
const staleLockMs = 2 * 60 * 1000;
const responseSnippetByteLimit = 1024;

interface ClaimedDelivery {
  id: string;
  event_id: string;
  endpoint_id: string;
  attempt_count: number;
  replay_count: number;
  lock_token: string;
  event_type: string;
  event_payload: Record<string, unknown>;
  event_created_at: Date;
  endpoint_url: string;
  endpoint_secret_encrypted: string;
}

interface DeliveryOutcome {
  succeeded: boolean;
  statusCode: number | null;
  responseSnippet: string | null;
  error: string | null;
  gone: boolean;
}

export interface DeliveryWorkerHandle {
  done: Promise<void>;
  stop: () => Promise<void>;
}

// Creates the HMAC signature over the timestamp and exact serialized request body.
export function createWebhookSignature(secret: string, timestamp: string, rawBody: string): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");

  return `v1=${digest}`;
}

// Atomically claims due or stale rows; SKIP LOCKED gives concurrent workers disjoint batches.
// A processing row becomes claimable again after two minutes if its previous worker crashed.
async function claimDueDeliveries(
  batchSize: number,
  projectId?: string,
): Promise<ClaimedDelivery[]> {
  const claimed = await pool.query<{ id: string }>(
    `WITH due_deliveries AS (
       SELECT id
       FROM deliveries AS candidate
       WHERE (
            (candidate.status = 'pending' AND candidate.next_attempt_at <= now()
             AND EXISTS (
               SELECT 1 FROM endpoints AS active_endpoint
               WHERE active_endpoint.id = candidate.endpoint_id
                 AND active_endpoint.enabled = true
             ))
         OR (candidate.status = 'processing' AND candidate.locked_at < now() - ($2 * interval '1 millisecond'))
       )
         AND ($3::uuid IS NULL OR EXISTS (
           SELECT 1
           FROM events AS scoped_event
           WHERE scoped_event.id = candidate.event_id
             AND scoped_event.project_id = $3
         ))
         AND (
           NOT EXISTS (
             SELECT 1
             FROM events AS demo_event
             INNER JOIN projects AS demo_project ON demo_project.id = demo_event.project_id
             INNER JOIN users AS demo_owner ON demo_owner.id = demo_project.user_id
             WHERE demo_event.id = candidate.event_id
               AND lower(demo_owner.email) = lower($4)
           )
           OR EXISTS (
             SELECT 1
             FROM endpoints AS demo_endpoint
             WHERE demo_endpoint.id = candidate.endpoint_id
               AND (
                 demo_endpoint.url = 'http://127.0.0.1:' || $5::text
                   || '/demo/receiver/' || demo_endpoint.id::text || '/success'
                 OR demo_endpoint.url = 'http://127.0.0.1:' || $5::text
                   || '/demo/receiver/' || demo_endpoint.id::text || '/fail'
                 OR demo_endpoint.url = 'http://127.0.0.1:' || $5::text
                   || '/demo/receiver/' || demo_endpoint.id::text || '/slow'
               )
           )
         )
       ORDER BY candidate.created_at ASC, candidate.id ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE deliveries AS delivery
     SET status = 'processing',
         locked_at = now(),
         updated_at = now()
     FROM due_deliveries
     WHERE delivery.id = due_deliveries.id
     RETURNING delivery.id`,
    [batchSize, staleLockMs, projectId ?? null, config.DEMO_EMAIL, config.PORT],
  );
  const claimedIds = claimed.rows.map((row) => row.id);

  if (claimedIds.length === 0) {
    return [];
  }

  const details = await pool.query<ClaimedDelivery>(
    `SELECT delivery.id,
            delivery.event_id,
            delivery.endpoint_id,
            delivery.attempt_count,
            delivery.replay_count,
            delivery.locked_at::text AS lock_token,
            event.type AS event_type,
            event.payload AS event_payload,
            event.created_at AS event_created_at,
            endpoint.url AS endpoint_url,
            endpoint.secret_encrypted AS endpoint_secret_encrypted
     FROM deliveries AS delivery
     INNER JOIN events AS event ON event.id = delivery.event_id
     INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
     WHERE delivery.id = ANY($1::uuid[])
       AND delivery.status = 'processing'`,
    [claimedIds],
  );

  return details.rows;
}

// Limits receiver response data to one kilobyte before storing an attempt snippet.
async function readResponseSnippet(
  response: IncomingMessage,
  timeoutSignal: AbortSignal,
): Promise<{ snippet: string | null; timedOut: boolean }> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let wasTruncated = false;
  const stopTimedOutResponse = (): void => {
    response.destroy(new Error("Webhook request timed out"));
  };
  timeoutSignal.addEventListener("abort", stopTimedOutResponse, { once: true });

  if (timeoutSignal.aborted) {
    stopTimedOutResponse();
  }

  try {
    for await (const responseChunk of response) {
      const chunk = Buffer.isBuffer(responseChunk) ? responseChunk : Buffer.from(responseChunk);
      const remainingBytes = responseSnippetByteLimit - totalBytes;
      const acceptedChunk = chunk.subarray(0, remainingBytes);
      chunks.push(acceptedChunk);
      totalBytes += acceptedChunk.length;

      if (acceptedChunk.length < chunk.length) {
        wasTruncated = true;
        response.destroy();
        break;
      }
    }
  } catch (error) {
    if (!wasTruncated && !timeoutSignal.aborted) {
      throw error;
    }
  } finally {
    timeoutSignal.removeEventListener("abort", stopTimedOutResponse);
  }

  let snippet = Buffer.concat(chunks).toString("utf8");

  while (Buffer.byteLength(snippet, "utf8") > responseSnippetByteLimit) {
    snippet = Array.from(snippet).slice(0, -1).join("");
  }

  return { snippet, timedOut: timeoutSignal.aborted };
}

// Sends a request through a socket pinned to an IP already checked for safety.
async function sendPinnedRequest(
  target: Awaited<ReturnType<typeof resolveEndpointTarget>>,
  headers: Record<string, string>,
  rawBody: string,
): Promise<{ response: IncomingMessage; timeoutSignal: AbortSignal }> {
  const pinnedLookup: LookupFunction = (_hostname, _options, callback) => {
    callback(null, target.address, target.family);
  };
  const transport = target.url.protocol === "https:" ? httpsRequest : httpRequest;
  const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);

  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = transport(
      target.url,
      {
        method: "POST",
        headers,
        lookup: pinnedLookup,
        signal: timeoutSignal,
      },
      resolve,
    );
    request.once("error", reject);
    request.end(rawBody);
  });

  return { response, timeoutSignal };
}

// Describes an error without adding request URLs, headers, or payloads.
function getSafeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : "Unknown delivery error";
  return Array.from(message).slice(0, 1000).join("");
}

// Sends one signed JSON webhook and treats every 2xx response as success.
async function sendWebhook(delivery: ClaimedDelivery): Promise<DeliveryOutcome> {
  let response: IncomingMessage;
  let responseStatus = 0;
  let timeoutSignal: AbortSignal;

  try {
    const target = await resolveEndpointTarget(delivery.endpoint_url);
    const secret = decryptEndpointSecret(delivery.endpoint_secret_encrypted);
    const rawBody = JSON.stringify({
      id: delivery.event_id,
      type: delivery.event_type,
      createdAt: delivery.event_created_at.toISOString(),
      data: delivery.event_payload,
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createWebhookSignature(secret, timestamp, rawBody);

    const requestResult = await sendPinnedRequest(target, {
        "Content-Type": "application/json",
        "User-Agent": "Hookline/1.0",
        "Webhook-Id": delivery.event_id,
        "Webhook-Timestamp": timestamp,
        "Webhook-Signature": signature,
      }, rawBody);
    response = requestResult.response;
    timeoutSignal = requestResult.timeoutSignal;
    responseStatus = response.statusCode ?? 0;
  } catch (error) {
    return {
      succeeded: false,
      statusCode: null,
      responseSnippet: null,
      error: getSafeErrorMessage(error),
      gone: false,
    };
  }

  let responseSnippet: string | null = null;
  let timedOut = false;

  try {
    const responseResult = await readResponseSnippet(response, timeoutSignal);
    responseSnippet = responseResult.snippet;
    timedOut = responseResult.timedOut;
  } catch {
    responseSnippet = null;
  }

  const statusIsSuccessful =
    responseStatus >= 200 && responseStatus < 300 && !timedOut;

  return {
    succeeded: statusIsSuccessful,
    statusCode: responseStatus,
    responseSnippet,
    error: statusIsSuccessful
      ? null
      : timedOut
        ? "Webhook request timed out"
        : `HTTP ${responseStatus}`,
    gone: responseStatus === 410,
  };
}

// Chooses a jittered retry delay for the attempt that just failed.
function getRetryDelayMs(
  attemptNumber: number,
  retryDelaysMs: readonly number[],
): number | null {
  const baseDelay = retryDelaysMs[attemptNumber - 1];

  if (baseDelay === undefined) {
    return null;
  }

  return Math.round(baseDelay * (0.8 + Math.random() * 0.4));
}

// Stores an attempt, schedules its retry, or marks it final within one transaction.
async function recordDeliveryOutcome(
  delivery: ClaimedDelivery,
  outcome: DeliveryOutcome,
  startedAt: Date,
  durationMs: number,
  retryDelaysMs: readonly number[],
): Promise<void> {
  const attemptNumber = delivery.attempt_count + 1;
  const retryDelayMs = outcome.succeeded || outcome.gone
    ? null
    : getRetryDelayMs(attemptNumber, retryDelaysMs);
  const finalStatus = outcome.succeeded
    ? "succeeded"
    : retryDelayMs === null
      ? "failed"
      : "pending";
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const updateResult = await client.query(
      `UPDATE deliveries
       SET attempt_count = $1,
           last_status_code = $2,
           last_error = $3,
           status = $4,
           next_attempt_at = CASE WHEN $5::bigint IS NULL THEN next_attempt_at
                                  ELSE now() + ($5::bigint * interval '1 millisecond') END,
           locked_at = NULL,
           updated_at = now()
       WHERE id = $6
         AND status = 'processing'
         AND locked_at = $7::timestamptz
       RETURNING id`,
      [
        attemptNumber,
        outcome.statusCode,
        outcome.error,
        finalStatus,
        retryDelayMs,
        delivery.id,
        delivery.lock_token,
      ],
    );

    if (updateResult.rows.length === 0) {
      await client.query("ROLLBACK");
      logger.warn({ deliveryId: delivery.id }, "Delivery lock was lost before recording its attempt");
      return;
    }

    await client.query(
      `INSERT INTO delivery_attempts
         (delivery_id, attempt_number, replay_number, started_at, duration_ms, status_code, response_snippet, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        delivery.id,
        attemptNumber,
        delivery.replay_count,
        startedAt,
        durationMs,
        outcome.statusCode,
        outcome.responseSnippet,
        outcome.error,
      ],
    );

    if (outcome.gone) {
      await client.query(
        `UPDATE endpoints
         SET enabled = false, updated_at = now()
         WHERE id = $1`,
        [delivery.endpoint_id],
      );
      await client.query(
        `UPDATE deliveries
         SET status = 'failed',
             last_error = 'Endpoint disabled after HTTP 410 Gone',
             locked_at = NULL,
             updated_at = now()
         WHERE endpoint_id = $1 AND status = 'pending'`,
        [delivery.endpoint_id],
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Sends one claimed delivery and records success, failure, or its next retry.
async function processDelivery(
  delivery: ClaimedDelivery,
  retryDelaysMs: readonly number[],
): Promise<void> {
  const startedAt = new Date();
  const startedAtMs = Date.now();
  const outcome = await sendWebhook(delivery);
  const durationMs = Math.max(0, Date.now() - startedAtMs);

  await recordDeliveryOutcome(delivery, outcome, startedAt, durationMs, retryDelaysMs);
}

// Waits one poll interval without keeping the process alive after shutdown.
async function waitForNextPoll(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
}

// Polls once per second while keeping no more than the configured deliveries active.
async function runWorkerLoop(
  isStopping: () => boolean,
  projectId: string | undefined,
  retryDelaysMs: readonly number[],
): Promise<void> {
  const activeDeliveries = new Set<Promise<void>>();
  let deliveryFailed = false;
  let deliveryError: unknown;

  // Starts one request while tracking it against the configured concurrency limit.
  function startDelivery(delivery: ClaimedDelivery): void {
    let deliveryTask: Promise<void>;
    deliveryTask = processDelivery(delivery, retryDelaysMs)
      .catch((error: unknown) => {
        deliveryFailed = true;
        deliveryError = error;
      })
      .finally(() => activeDeliveries.delete(deliveryTask));
    activeDeliveries.add(deliveryTask);
  }

  try {
    while (!isStopping()) {
      if (deliveryFailed) {
        throw deliveryError;
      }

      const availableSlots = config.DELIVERY_CONCURRENCY - activeDeliveries.size;

      if (availableSlots > 0) {
        const deliveries = await claimDueDeliveries(availableSlots, projectId);
        deliveries.forEach(startDelivery);
      }

      if (!isStopping()) {
        await waitForNextPoll();
      }
    }
  } catch (error) {
    await Promise.allSettled(Array.from(activeDeliveries));
    throw deliveryFailed ? deliveryError : error;
  }

  await Promise.all(Array.from(activeDeliveries));

  if (deliveryFailed) {
    throw deliveryError;
  }
}

// Starts the loop; projectId can limit a local worker to one project's deliveries.
export function startDeliveryWorker(
  options: { projectId?: string; retryDelaysMs?: readonly number[] } = {},
): DeliveryWorkerHandle {
  let stopping = false;
  const done = runWorkerLoop(
    () => stopping,
    options.projectId,
    options.retryDelaysMs ?? config.DELIVERY_RETRY_DELAYS_MS,
  );

  return {
    done,
    stop: async () => {
      stopping = true;
      await done;
    },
  };
}
