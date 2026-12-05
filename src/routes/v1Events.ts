// This file accepts project events, fans them out to endpoints, and lists delivery state.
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
import {
  createEventSchema,
  idempotencyKeySchema,
  listEventsQuerySchema,
} from "../validators/events";

const router = Router();
const eventIdSchema = z.string().uuid();
const maximumPayloadBytes = config.EVENT_PAYLOAD_LIMIT_BYTES;

interface EventRow {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: Date;
}

// Validates the event UUID before looking it up in the authenticated project.
const validateEventId: RequestHandler = (request, response, next) => {
  const parsedId = eventIdSchema.safeParse(request.params.id);

  if (!parsedId.success) {
    response.status(400).json({ error: "Event id must be a valid UUID" });
    return;
  }

  request.params.id = parsedId.data;
  next();
};

// Inserts an event and all matching pending deliveries in a single transaction.
const createEvent: RequestHandler = asyncHandler(async function createEvent(request, response) {
  const parsedBody = createEventSchema.safeParse(request.body);

  if (!parsedBody.success) {
    const typeIssue = parsedBody.error.issues.find((issue) => issue.path[0] === "type");
    const dataIssue = parsedBody.error.issues.find((issue) => issue.path[0] === "data");
    response.status(400).json({
      error: typeIssue
        ? "Enter a valid event type."
        : dataIssue
          ? "Event data must be a JSON object."
          : "Event type or data is invalid",
    });
    return;
  }

  const payloadJson = JSON.stringify(parsedBody.data.data);

  if (Buffer.byteLength(payloadJson, "utf8") > maximumPayloadBytes) {
    response.status(413).json({ error: "Event data must not exceed 256 KB" });
    return;
  }

  const rawIdempotencyKey = request.get("idempotency-key");
  let idempotencyKey: string | null = null;

  if (rawIdempotencyKey !== undefined) {
    const parsedIdempotencyKey = idempotencyKeySchema.safeParse(rawIdempotencyKey);

    if (!parsedIdempotencyKey.success) {
      response.status(400).json({ error: "Idempotency-Key must be between 1 and 128 characters" });
      return;
    }

    idempotencyKey = parsedIdempotencyKey.data;
  }

  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const insertedEvent = await client.query<EventRow>(
      `INSERT INTO events (project_id, type, payload, idempotency_key)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (project_id, idempotency_key)
         WHERE idempotency_key IS NOT NULL
       DO NOTHING
       RETURNING id, type, payload, created_at`,
      [projectId, parsedBody.data.type, payloadJson, idempotencyKey],
    );
    const event = insertedEvent.rows[0];

    if (!event) {
      const originalEvent = await client.query<EventRow>(
        `SELECT id, type, payload, created_at
         FROM events
         WHERE project_id = $1 AND idempotency_key = $2`,
        [projectId, idempotencyKey],
      );

      if (!originalEvent.rows[0]) {
        throw new Error("Idempotency conflict did not return the existing event");
      }

      await client.query("COMMIT");
      response.status(200).json({
        event_id: originalEvent.rows[0].id,
        event: {
          id: originalEvent.rows[0].id,
          type: originalEvent.rows[0].type,
          data: originalEvent.rows[0].payload,
          created_at: originalEvent.rows[0].created_at,
        },
        deliveries_created: 0,
      });
      return;
    }

    const deliveryResult = await client.query<{ id: string }>(
      `INSERT INTO deliveries (event_id, endpoint_id, status, next_attempt_at)
       SELECT $1, endpoint.id, 'pending', now()
       FROM endpoints AS endpoint
       WHERE endpoint.project_id = $2
         AND endpoint.enabled = true
         AND (cardinality(endpoint.event_types) = 0 OR $3 = ANY(endpoint.event_types))
         AND (
           NOT EXISTS (
             SELECT 1
             FROM projects AS demo_project
             INNER JOIN users AS demo_owner ON demo_owner.id = demo_project.user_id
             WHERE demo_project.id = endpoint.project_id
               AND lower(demo_owner.email) = lower($4)
           )
           OR endpoint.url = 'http://127.0.0.1:' || $5::text
             || '/demo/receiver/' || endpoint.id::text || '/success'
           OR endpoint.url = 'http://127.0.0.1:' || $5::text
             || '/demo/receiver/' || endpoint.id::text || '/fail'
           OR endpoint.url = 'http://127.0.0.1:' || $5::text
             || '/demo/receiver/' || endpoint.id::text || '/slow'
         )
       RETURNING id`,
      [event.id, projectId, event.type, config.DEMO_EMAIL, config.PORT],
    );
    await client.query("COMMIT");

    response.status(202).json({
      event_id: event.id,
      event: {
        id: event.id,
        type: event.type,
        data: event.payload,
        created_at: event.created_at,
      },
      deliveries_created: deliveryResult.rows.length,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

// Lists events newest-first with an optional event type and bounded page size.
const listEvents: RequestHandler = asyncHandler(async function listEvents(request, response) {
  const parsedQuery = listEventsQuerySchema.safeParse(request.query);

  if (!parsedQuery.success) {
    response.status(400).json({ error: "Event list query is invalid" });
    return;
  }

  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const { page, limit, type } = parsedQuery.data;
  const offset = (page - 1) * limit;
  const [result, countResult, availableTypesResult] = await Promise.all([
    pool.query<EventRow>(
    `SELECT id, type, payload, created_at
     FROM events
     WHERE project_id = $1 AND ($2::text IS NULL OR type = $2)
     ORDER BY created_at DESC, id DESC
     LIMIT $3 OFFSET $4`,
    [projectId, type ?? null, limit, offset],
    ),
    pool.query<{ total: string }>(
      `SELECT count(*) AS total
       FROM events
       WHERE project_id = $1 AND ($2::text IS NULL OR type = $2)`,
      [projectId, type ?? null],
    ),
    pool.query<{ type: string }>(
      `SELECT DISTINCT type
       FROM events
       WHERE project_id = $1
       ORDER BY type`,
      [projectId],
    ),
  ]);

  response.status(200).json({
    events: result.rows.map((event) => ({
      id: event.id,
      type: event.type,
      data: event.payload,
      created_at: event.created_at,
    })),
    available_types: availableTypesResult.rows.map((eventType) => eventType.type),
    pagination: { page, limit, total: Number(countResult.rows[0].total) },
  });
});

// Returns one project event and its own delivery status rows.
const getEvent: RequestHandler = asyncHandler(async function getEvent(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const eventResult = await pool.query<EventRow>(
    `SELECT id, type, payload, created_at
     FROM events
     WHERE id = $1 AND project_id = $2`,
    [request.params.id, projectId],
  );
  const event = eventResult.rows[0];

  if (!event) {
    response.status(404).json({ error: "Event not found" });
    return;
  }

  const deliveryResult = await pool.query<{
    id: string;
    endpoint_id: string;
    status: string;
    attempt_count: number;
  }>(
    `SELECT delivery.id, delivery.endpoint_id, delivery.status, delivery.attempt_count
     FROM deliveries AS delivery
     INNER JOIN endpoints AS endpoint ON endpoint.id = delivery.endpoint_id
     WHERE delivery.event_id = $1 AND endpoint.project_id = $2
     ORDER BY delivery.created_at ASC, delivery.id ASC`,
    [event.id, projectId],
  );

  response.status(200).json({
    event: {
      id: event.id,
      type: event.type,
      data: event.payload,
      created_at: event.created_at,
    },
    deliveries: deliveryResult.rows,
  });
});

router.use(authenticateProjectScope, apiKeyRateLimiter, projectIpRateLimiter);
router.get("/", validateEmptyBody, listEvents);
router.post("/", validateEmptyQuery, requireCsrfHeader, createEvent);
router.get("/:id", validateEventId, validateEmptyQuery, validateEmptyBody, getEvent);

export { router as v1EventsRouter };
