// This file manages project endpoints without ever returning stored secrets.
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
  encryptEndpointSecret,
  generateEndpointSecret,
} from "../services/endpointSecrets";
import { resolveEndpointTarget } from "../services/endpointSecurity";
import {
  createEndpointSchema,
  updateEndpointSchema,
} from "../validators/endpoints";

const router = Router();
const endpointIdSchema = z.string().uuid();

interface EndpointRow {
  id: string;
  project_id: string;
  url: string;
  description: string | null;
  event_types: string[];
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

// Checks an endpoint ID and its project before any endpoint-specific action.
const validateEndpointId: RequestHandler = (request, response, next) => {
  const parsedId = endpointIdSchema.safeParse(request.params.id);

  if (!parsedId.success) {
    response.status(400).json({ error: "Endpoint id must be a valid UUID" });
    return;
  }

  request.params.id = parsedId.data;
  next();
};

// Lists endpoint metadata for the authenticated project without secret material.
const listEndpoints: RequestHandler = asyncHandler(async function listEndpoints(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const result = await pool.query<EndpointRow>(
    `SELECT id, project_id, url, description, event_types, enabled, created_at, updated_at
     FROM endpoints
     WHERE project_id = $1
     ORDER BY created_at DESC, id DESC`,
    [projectId],
  );
  response.status(200).json({ endpoints: result.rows });
});

// Creates an endpoint under a project lock so its configured cap cannot be raced.
const createEndpoint: RequestHandler = asyncHandler(async function createEndpoint(request, response) {
  const parsedBody = createEndpointSchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "Endpoint details are invalid" });
    return;
  }

  const authContext = request.authContext;
  const projectId = authContext?.projectId;

  if (!authContext || !projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  try {
    await resolveEndpointTarget(parsedBody.data.url);
  } catch (error) {
    response.status(400).json({
      error: error instanceof Error ? error.message : "Endpoint address is not allowed",
    });
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const projectResult = await client.query<{ id: string }>(
      `SELECT id
       FROM projects
       WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2)
       FOR UPDATE`,
      [projectId, authContext.type === "owner" ? authContext.userId : null],
    );

    if (!projectResult.rows[0]) {
      await client.query("ROLLBACK");
      response.status(404).json({ error: "Project not found" });
      return;
    }

    const countResult = await client.query<{ endpoint_count: string }>(
      "SELECT count(*) AS endpoint_count FROM endpoints WHERE project_id = $1",
      [projectId],
    );

    if (Number(countResult.rows[0].endpoint_count) >= config.ENDPOINTS_PER_PROJECT) {
      await client.query("ROLLBACK");
      response.status(409).json({ error: "Project endpoint limit reached" });
      return;
    }

    const secret = generateEndpointSecret();
    const encryptedSecret = encryptEndpointSecret(secret);
    const result = await client.query<EndpointRow>(
      `INSERT INTO endpoints (project_id, url, description, event_types, secret_encrypted)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, project_id, url, description, event_types, enabled, created_at, updated_at`,
      [
        projectId,
        parsedBody.data.url,
        parsedBody.data.description ?? null,
        parsedBody.data.event_types,
        encryptedSecret,
      ],
    );
    await client.query("COMMIT");
    response.status(201).json({
      endpoint: result.rows[0],
      secret,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

// Loads one endpoint only when it belongs to the authenticated project.
const getEndpoint: RequestHandler = asyncHandler(async function getEndpoint(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const result = await pool.query<EndpointRow>(
    `SELECT id, project_id, url, description, event_types, enabled, created_at, updated_at
     FROM endpoints
     WHERE id = $1 AND project_id = $2`,
    [request.params.id, projectId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Endpoint not found" });
    return;
  }

  response.status(200).json({ endpoint: result.rows[0] });
});

// Updates endpoint settings without reading or returning its encrypted secret.
const updateEndpoint: RequestHandler = asyncHandler(async function updateEndpoint(request, response) {
  const parsedBody = updateEndpointSchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "Endpoint update is invalid" });
    return;
  }

  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  if (parsedBody.data.url) {
    try {
      await resolveEndpointTarget(parsedBody.data.url);
    } catch (error) {
      response.status(400).json({
        error: error instanceof Error ? error.message : "Endpoint address is not allowed",
      });
      return;
    }
  }

  const result = await pool.query<EndpointRow>(
    `UPDATE endpoints
     SET url = COALESCE($1, url),
         description = CASE WHEN $2::boolean THEN $3::text ELSE description END,
         event_types = COALESCE($4::text[], event_types),
         enabled = COALESCE($5::boolean, enabled),
         updated_at = now()
     WHERE id = $6 AND project_id = $7
     RETURNING id, project_id, url, description, event_types, enabled, created_at, updated_at`,
    [
      parsedBody.data.url ?? null,
      Object.prototype.hasOwnProperty.call(parsedBody.data, "description"),
      parsedBody.data.description ?? null,
      parsedBody.data.event_types ?? null,
      parsedBody.data.enabled ?? null,
      request.params.id,
      projectId,
    ],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Endpoint not found" });
    return;
  }

  response.status(200).json({ endpoint: result.rows[0] });
});

// Deletes an endpoint only from the authenticated project.
const deleteEndpoint: RequestHandler = asyncHandler(async function deleteEndpoint(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const result = await pool.query<{ id: string }>(
    "DELETE FROM endpoints WHERE id = $1 AND project_id = $2 RETURNING id",
    [request.params.id, projectId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Endpoint not found" });
    return;
  }

  response.status(200).json({ id: result.rows[0].id, deleted: true });
});

// Rotates an endpoint secret and returns its new plaintext value exactly once.
const rotateEndpointSecret: RequestHandler = asyncHandler(async function rotateEndpointSecret(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const secret = generateEndpointSecret();
  const result = await pool.query<{ id: string }>(
    `UPDATE endpoints
     SET secret_encrypted = $1, updated_at = now()
     WHERE id = $2 AND project_id = $3
     RETURNING id`,
    [encryptEndpointSecret(secret), request.params.id, projectId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Endpoint not found" });
    return;
  }

  response.status(200).json({ id: result.rows[0].id, secret });
});

// Creates one signed test event and delivery for the selected project endpoint.
const testEndpoint: RequestHandler = asyncHandler(async function testEndpoint(request, response) {
  const projectId = request.authContext?.projectId;

  if (!projectId) {
    response.status(401).json({ error: "Project authentication required" });
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const endpoint = await client.query<{ id: string }>(
      `SELECT id
       FROM endpoints
       WHERE id = $1 AND project_id = $2 AND enabled = true
       FOR UPDATE`,
      [request.params.id, projectId],
    );

    if (!endpoint.rows[0]) {
      await client.query("ROLLBACK");
      const existing = await pool.query<{ id: string }>(
        "SELECT id FROM endpoints WHERE id = $1 AND project_id = $2",
        [request.params.id, projectId],
      );
      response.status(existing.rows[0] ? 409 : 404).json({
        error: existing.rows[0] ? "Enable the endpoint before sending a test" : "Endpoint not found",
      });
      return;
    }

    const event = await client.query<{ id: string }>(
      `INSERT INTO events (project_id, type, payload)
       VALUES ($1, 'hookline.test', $2::jsonb)
       RETURNING id`,
      [projectId, JSON.stringify({ message: "This is a test webhook from Hookline." })],
    );
    const delivery = await client.query<{ id: string }>(
      `INSERT INTO deliveries (event_id, endpoint_id, status, next_attempt_at)
       VALUES ($1, $2, 'pending', now())
       RETURNING id`,
      [event.rows[0].id, endpoint.rows[0].id],
    );
    await client.query("COMMIT");
    response.status(202).json({
      event_id: event.rows[0].id,
      delivery_id: delivery.rows[0].id,
      status: "pending",
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

router.use(authenticateProjectScope, apiKeyRateLimiter, projectIpRateLimiter, validateEmptyQuery);
router.get("/", validateEmptyBody, listEndpoints);
router.post("/", requireCsrfHeader, createEndpoint);
router.post("/:id/test", validateEndpointId, validateEmptyBody, requireCsrfHeader, testEndpoint);
router.get("/:id", validateEndpointId, validateEmptyBody, getEndpoint);
router.patch("/:id", validateEndpointId, requireCsrfHeader, updateEndpoint);
router.delete("/:id", validateEndpointId, validateEmptyBody, requireCsrfHeader, deleteEndpoint);
router.post("/:id/rotate-secret", validateEndpointId, validateEmptyBody, requireCsrfHeader, rotateEndpointSecret);

export { router as v1EndpointsRouter };
