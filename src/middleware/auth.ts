// This file authenticates dashboard sessions and project API keys.
import type { Request, RequestHandler, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { findActiveApiKey, markApiKeyUsed } from "../services/apiKeys";
import type { AuthContext } from "../types/auth";
import { asyncHandler } from "./asyncHandler";

const sessionCookieName = "hookline_session";
const sessionClaimsSchema = z.object({ sub: z.string().uuid() });
const sessionTokenSchema = z.string().min(1).max(4096);
const bearerHeaderSchema = z.string().regex(/^Bearer (hl_live_[A-Za-z0-9_-]{43})$/);
const projectIdSchema = z.string().uuid();

// Reads a valid session cookie and confirms that its owner still exists.
export async function getSessionOwnerId(request: Request): Promise<string | null> {
  const parsedToken = sessionTokenSchema.safeParse(request.cookies?.[sessionCookieName]);

  if (!parsedToken.success) {
    return null;
  }

  let claims: string | JwtPayload;

  try {
    claims = jwt.verify(parsedToken.data, config.JWT_SECRET, { issuer: "hookline" });
  } catch {
    return null;
  }

  const parsedClaims = sessionClaimsSchema.safeParse(claims);

  if (!parsedClaims.success) {
    return null;
  }

  const result = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE id = $1",
    [parsedClaims.data.sub],
  );

  return result.rows[0]?.id ?? null;
}

// Requires a valid owner session cookie for dashboard management routes.
async function authenticateOwner(request: Request, response: Response, next: Parameters<RequestHandler>[2]): Promise<void> {
  const userId = await getSessionOwnerId(request);

  if (!userId) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  request.authContext = { type: "owner", userId };
  next();
}

export const requireOwner = asyncHandler(authenticateOwner);

// Accepts either an owner cookie or a project API key on project-scoped reads.
async function authenticateProjectRequest(
  request: Request,
  response: Response,
  next: Parameters<RequestHandler>[2],
): Promise<void> {
  const parsedProjectId = projectIdSchema.safeParse(request.params.projectId);
  const authorization = request.get("authorization");

  if (!parsedProjectId.success) {
    response.status(400).json({ error: "Project id must be a valid UUID" });
    return;
  }

  const projectId = parsedProjectId.data;

  if (authorization !== undefined) {
    const parsedHeader = bearerHeaderSchema.safeParse(authorization);

    if (!parsedHeader.success) {
      response.status(401).json({ error: "Invalid bearer API key" });
      return;
    }

    const fullKey = parsedHeader.data.slice("Bearer ".length);
    const apiKey = await findActiveApiKey(fullKey);

    if (!apiKey) {
      response.status(401).json({ error: "Invalid or revoked API key" });
      return;
    }

    if (apiKey.project_id !== projectId) {
      response.status(404).json({ error: "Project not found" });
      return;
    }

    if (!(await markApiKeyUsed(apiKey.id, apiKey.project_id))) {
      response.status(401).json({ error: "Invalid or revoked API key" });
      return;
    }

    request.authContext = {
      type: "api_key",
      projectId: apiKey.project_id,
      apiKeyId: apiKey.id,
    };
    next();
    return;
  }

  const userId = await getSessionOwnerId(request);

  if (!userId) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  request.authContext = { type: "owner", userId, projectId };
  next();
}

export const authenticateProject = asyncHandler(authenticateProjectRequest);

// Returns the authentication context after the route's auth middleware runs.
export function getAuthContext(request: Request): AuthContext | null {
  return request.authContext ?? null;
}
