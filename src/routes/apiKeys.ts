// This file creates, lists, and revokes API keys within owner-owned projects.
import { createHash, randomBytes } from "node:crypto";
import type { RequestHandler } from "express";
import { Router } from "express";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { asyncHandler } from "../middleware/asyncHandler";
import { getAuthContext, requireOwner } from "../middleware/auth";
import { requireCsrfHeader } from "../middleware/csrf";
import {
  validateApiKeyId,
  validateEmptyBody,
  validateEmptyQuery,
  validateProjectId,
} from "../middleware/validation";

const router = Router({ mergeParams: true });
const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
}).strict();

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  created_at: Date;
  last_used_at?: Date | null;
  revoked_at?: Date | null;
}

// Creates a random API key and stores only its SHA-256 hash.
const createApiKey: RequestHandler = asyncHandler(async function createApiKey(request, response) {
  const parsedBody = createApiKeySchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "API key name must be between 1 and 100 characters" });
    return;
  }

  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const client = await pool.connect();
  let apiKey: ApiKeyRow | undefined;
  let fullKey: string | undefined;

  try {
    await client.query("BEGIN");
    const project = await client.query<{ id: string }>(
      "SELECT id FROM projects WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [request.params.projectId, authContext.userId],
    );

    if (!project.rows[0]) {
      await client.query("ROLLBACK");
      response.status(404).json({ error: "Project not found" });
      return;
    }

    const activeKeys = await client.query<{ count: string }>(
      "SELECT count(*) FROM api_keys WHERE project_id = $1 AND revoked_at IS NULL",
      [request.params.projectId],
    );

    if (Number(activeKeys.rows[0].count) >= config.MAX_API_KEYS_PER_PROJECT) {
      await client.query("ROLLBACK");
      response.status(409).json({ error: "Project API key limit reached" });
      return;
    }

    fullKey = `hl_live_${randomBytes(32).toString("base64url")}`;
    const keyHash = createHash("sha256").update(fullKey).digest("hex");
    const result = await client.query<ApiKeyRow>(
      `INSERT INTO api_keys (project_id, name, key_prefix, key_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, key_prefix, created_at`,
      [
        request.params.projectId,
        parsedBody.data.name,
        fullKey.slice(0, 8),
        keyHash,
      ],
    );
    apiKey = result.rows[0];
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (!apiKey || !fullKey) {
    throw new Error("API key creation completed without returning the new key");
  }

  response.status(201).json({
    api_key: {
      id: apiKey.id,
      name: apiKey.name,
      key_prefix: apiKey.key_prefix,
      created_at: apiKey.created_at,
      key: fullKey,
    },
  });
});

// Lists key metadata without returning any key hashes or full key values.
const listApiKeys: RequestHandler = asyncHandler(async function listApiKeys(request, response) {
  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<ApiKeyRow>(
    `SELECT k.id, k.name, k.key_prefix, k.created_at, k.last_used_at, k.revoked_at
     FROM api_keys AS k
     INNER JOIN projects AS p ON p.id = k.project_id
     WHERE p.id = $1 AND p.user_id = $2
     ORDER BY k.created_at DESC`,
    [request.params.projectId, authContext.userId],
  );

  if (result.rows.length === 0) {
    const projectResult = await pool.query<{ id: string }>(
      "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
      [request.params.projectId, authContext.userId],
    );

    if (projectResult.rows.length === 0) {
      response.status(404).json({ error: "Project not found" });
      return;
    }
  }

  response.status(200).json({ api_keys: result.rows });
});

// Revokes a key only when both the project and its owner match the request.
const revokeApiKey: RequestHandler = asyncHandler(async function revokeApiKey(request, response) {
  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<{ id: string }>(
    `UPDATE api_keys AS k
     SET revoked_at = now()
     FROM projects AS p
     WHERE k.id = $1
       AND k.project_id = p.id
       AND p.id = $2
       AND p.user_id = $3
       AND k.revoked_at IS NULL
     RETURNING k.id`,
    [request.params.keyId, request.params.projectId, authContext.userId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "API key not found" });
    return;
  }

  response.status(200).json({ id: result.rows[0].id, revoked: true });
});

router.use(validateProjectId, validateEmptyQuery, requireOwner);
router.post("/", requireCsrfHeader, createApiKey);
router.get("/", validateEmptyBody, listApiKeys);
router.delete("/:keyId", validateApiKeyId, validateEmptyBody, requireCsrfHeader, revokeApiKey);

export { router as apiKeyRouter };
