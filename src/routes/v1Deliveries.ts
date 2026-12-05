// This file lists, inspects, and replays deliveries within one authenticated project.
import type { RequestHandler } from "express";
import { Router } from "express";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { asyncHandler } from "../middleware/asyncHandler";
import { requireCsrfHeader } from "../middleware/csrf";
import { authenticateProjectScope } from "../middleware/projectScope";
import { apiKeyRateLimiter, projectIpRateLimiter } from "../middleware/projectRateLimit";
import { validateEmptyBody, validateEmptyQuery } from "../middleware/validation";
import { isDemoReceiverEndpointUrl } from "../services/endpointSecurity";

const router = Router();
const deliveryIdSchema = z.string().uuid();
const listDeliveriesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["pending", "processing", "succeeded", "failed"]).optional(),
  endpoint_id: z.string().uuid().optional(),
}).strict();

interface DeliveryRow {
  id: string;
  event_id: string;
  endpoint_id: string;
  status: string;
  attempt_count: number;
  replay_count: number;
  next_attempt_at: Date;
  last_status_code: number | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

interface AttemptRow {
  attempt_number: number;
  replay_number: number;
  started_at: Date;
  duration_ms: number | null;
  status_code: number | null;
  response_snippet: string | null;
  error: string | null;
}

// Rejects invalid delivery IDs before database lookups.
const validateDeliveryId: RequestHandler = (request, response, next) => {
  const parsedId = deliveryIdSchema.safeParse(request.params.id);

  if (!parsedId.success) {
    response.status(400).json({ error: "Delivery id must be a valid UUID" });
    return;
  }

  request.params.id = parsedId.data;
  next();
};

// Lists deliveries newest-first while filtering through their owning project.
const listDeliveries: RequestHandler = asyncHandler(async function listDeliveries(request, response) {
  const parsedQuery = listDeliveriesQuerySchema.safeParse(request.query);

  if (!parsedQuery.success) {
    response.status(400).json({ error: "Delivery list query is invalid" });
    return;
  }

  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const { page, limit, status, endpoint_id } = parsedQuery.data;
  const [result, countResult] = await Promise.all([
    pool.query<DeliveryRow>(
    `SELECT delivery.id, delivery.event_id, delivery.endpoint_id, delivery.status,
            delivery.attempt_count, delivery.replay_count, delivery.next_attempt_at,
            delivery.last_status_code, delivery.last_error, delivery.created_at, delivery.updated_at
     FROM deliveries AS delivery
     INNER JOIN events AS event ON event.id = delivery.event_id
     INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
     WHERE event.project_id = $1 AND endpoint.project_id = $1
       AND ($2::text IS NULL OR delivery.status = $2)
       AND ($5::uuid IS NULL OR delivery.endpoint_id = $5)
     ORDER BY delivery.created_at DESC, delivery.id DESC
     LIMIT $3 OFFSET $4`,
    [projectId, status ?? null, limit, (page - 1) * limit, endpoint_id ?? null],
    ),
    pool.query<{ total: string }>(
      `SELECT count(*) AS total
       FROM deliveries AS delivery
       INNER JOIN events AS event ON event.id = delivery.event_id
       INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
       WHERE event.project_id = $1 AND endpoint.project_id = $1
         AND ($2::text IS NULL OR delivery.status = $2)
         AND ($3::uuid IS NULL OR delivery.endpoint_id = $3)`,
      [projectId, status ?? null, endpoint_id ?? null],
    ),
  ]);

  response.status(200).json({
    deliveries: result.rows,
    pagination: { page, limit, total: Number(countResult.rows[0].total) },
  });
});

// Returns delivery details and only its attempts when the project owns the event and endpoint.
const getDelivery: RequestHandler = asyncHandler(async function getDelivery(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const deliveryResult = await pool.query<DeliveryRow>(
    `SELECT delivery.id, delivery.event_id, delivery.endpoint_id, delivery.status,
            delivery.attempt_count, delivery.replay_count, delivery.next_attempt_at,
            delivery.last_status_code, delivery.last_error, delivery.created_at, delivery.updated_at
     FROM deliveries AS delivery
     INNER JOIN events AS event ON event.id = delivery.event_id
     INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
     WHERE delivery.id = $1 AND event.project_id = $2 AND endpoint.project_id = $2`,
    [request.params.id, projectId],
  );
  const delivery = deliveryResult.rows[0];

  if (!delivery) {
    response.status(404).json({ error: "Delivery not found" });
    return;
  }

  const attempts = await pool.query<AttemptRow>(
    `SELECT attempt.attempt_number, attempt.replay_number, attempt.started_at,
            attempt.duration_ms, attempt.status_code, attempt.response_snippet, attempt.error
     FROM delivery_attempts AS attempt
     INNER JOIN deliveries AS delivery ON delivery.id = attempt.delivery_id
     INNER JOIN events AS event ON event.id = delivery.event_id
     WHERE attempt.delivery_id = $1 AND event.project_id = $2
     ORDER BY attempt.replay_number DESC, attempt.attempt_number DESC`,
    [delivery.id, projectId],
  );

  response.status(200).json({ delivery, attempts: attempts.rows });
});

// Requeues a completed delivery while keeping its earlier attempt history intact.
const replayDelivery: RequestHandler = asyncHandler(async function replayDelivery(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const deliveryScope = await pool.query<{
    endpoint_id: string;
    endpoint_url: string;
    is_demo_account: boolean;
  }>(
    `SELECT endpoint.id AS endpoint_id,
            endpoint.url AS endpoint_url,
            lower(owner.email) = lower($3) AS is_demo_account
     FROM deliveries AS delivery
     INNER JOIN events AS event ON event.id = delivery.event_id
     INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
     INNER JOIN projects AS project ON project.id = endpoint.project_id
     INNER JOIN users AS owner ON owner.id = project.user_id
     WHERE delivery.id = $1 AND event.project_id = $2 AND endpoint.project_id = $2`,
    [request.params.id, projectId, config.DEMO_EMAIL],
  );
  const scopedDelivery = deliveryScope.rows[0];

  if (
    scopedDelivery?.is_demo_account &&
    !isDemoReceiverEndpointUrl(scopedDelivery.endpoint_url, scopedDelivery.endpoint_id)
  ) {
    response.status(403).json({
      error: "Demo accounts cannot replay deliveries to external endpoints.",
    });
    return;
  }

  const result = await pool.query<{ id: string; replay_count: number }>(
    `UPDATE deliveries AS delivery
     SET status = 'pending',
         attempt_count = 0,
         replay_count = delivery.replay_count + 1,
         next_attempt_at = now(),
         last_status_code = NULL,
         last_error = NULL,
         locked_at = NULL,
         updated_at = now()
     FROM events AS event, endpoints AS endpoint
     WHERE delivery.id = $1
       AND delivery.event_id = event.id
       AND delivery.endpoint_id = endpoint.id
       AND event.project_id = $2
       AND endpoint.project_id = $2
       AND endpoint.enabled = true
       AND delivery.status IN ('succeeded', 'failed')
     RETURNING delivery.id, delivery.replay_count`,
    [request.params.id, projectId],
  );

  if (!result.rows[0]) {
    const existing = await pool.query<{ status: string; enabled: boolean }>(
      `SELECT delivery.status, endpoint.enabled
       FROM deliveries AS delivery
       INNER JOIN events AS event ON event.id = delivery.event_id
       INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
       WHERE delivery.id = $1 AND event.project_id = $2 AND endpoint.project_id = $2`,
      [request.params.id, projectId],
    );

    if (!existing.rows[0]) {
      response.status(404).json({ error: "Delivery not found" });
      return;
    }

    response.status(409).json({
      error: existing.rows[0].enabled
        ? "Only completed deliveries can be replayed"
        : "Enable the endpoint before replaying this delivery",
    });
    return;
  }

  response.status(202).json({
    delivery_id: result.rows[0].id,
    replay_count: result.rows[0].replay_count,
    status: "pending",
  });
});

router.use(authenticateProjectScope, apiKeyRateLimiter, projectIpRateLimiter);
router.get("/", validateEmptyBody, listDeliveries);
router.get("/:id", validateDeliveryId, validateEmptyQuery, validateEmptyBody, getDelivery);
router.post("/:id/replay", validateDeliveryId, validateEmptyQuery, validateEmptyBody, requireCsrfHeader, replayDelivery);

export { router as v1DeliveriesRouter };
