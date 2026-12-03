// This file resolves and authenticates a project for versioned project routes.
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { findActiveApiKey, markApiKeyUsed } from "../services/apiKeys";
import type { AuthContext } from "../types/auth";
import { asyncHandler } from "./asyncHandler";
import { getSessionOwnerId } from "./auth";

const projectIdSchema = z.string().uuid();
const bearerHeaderSchema = z.string().regex(/^Bearer (hl_live_[A-Za-z0-9_-]{43})$/);

// Authenticates a bearer key and updates only that project's key usage time.
async function authenticateApiKey(fullKey: string, response: Response): Promise<AuthContext | null> {
  const apiKey = await findActiveApiKey(fullKey);

  if (!apiKey) {
    response.status(401).json({ error: "Invalid or revoked API key" });
    return null;
  }

  if (!(await markApiKeyUsed(apiKey.id, apiKey.project_id))) {
    response.status(401).json({ error: "Invalid or revoked API key" });
    return null;
  }

  return { type: "api_key", projectId: apiKey.project_id, apiKeyId: apiKey.id };
}

// Authenticates a cookie owner and verifies the selected project belongs to them.
async function authenticateCookieOwner(projectId: string, request: Request, response: Response): Promise<AuthContext | null> {
  const userId = await getSessionOwnerId(request);

  if (!userId) {
    response.status(401).json({ error: "Authentication required" });
    return null;
  }

  const project = await pool.query<{ id: string }>(
    "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
    [projectId, userId],
  );

  if (!project.rows[0]) {
    response.status(404).json({ error: "Project not found" });
    return null;
  }

  return { type: "owner", userId, projectId };
}

// Sets the project context from a bearer key or a cookie plus X-Project-Id.
async function resolveProjectScope(request: Request, response: Response, next: Parameters<RequestHandler>[2]): Promise<void> {
  const authorization = request.get("authorization");
  let authContext: AuthContext | null;

  if (authorization !== undefined) {
    const parsedHeader = bearerHeaderSchema.safeParse(authorization);

    if (!parsedHeader.success) {
      response.status(401).json({ error: "Invalid bearer API key" });
      return;
    }

    authContext = await authenticateApiKey(parsedHeader.data.slice("Bearer ".length), response);

    if (!authContext) {
      return;
    }

    const requestedProjectId = request.get("x-project-id");

    if (requestedProjectId) {
      const parsedProjectId = projectIdSchema.safeParse(requestedProjectId);

      if (!parsedProjectId.success) {
        response.status(400).json({ error: "X-Project-Id must contain a valid project UUID" });
        return;
      }

      if (parsedProjectId.data !== authContext.projectId) {
        response.status(404).json({ error: "Project not found" });
        return;
      }
    }
  } else {
    const parsedProjectId = projectIdSchema.safeParse(request.get("x-project-id"));

    if (!parsedProjectId.success) {
      response.status(400).json({ error: "X-Project-Id must contain a valid project UUID" });
      return;
    }

    authContext = await authenticateCookieOwner(parsedProjectId.data, request, response);

    if (!authContext) {
      return;
    }
  }

  request.authContext = authContext;
  next();
}

export const authenticateProjectScope = asyncHandler(resolveProjectScope);
