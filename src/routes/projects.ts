// This file implements owner-scoped project creation, listing, reading, updates, and deletion.
import type { RequestHandler } from "express";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool";
import { asyncHandler } from "../middleware/asyncHandler";
import { authenticateProject, getAuthContext, requireOwner } from "../middleware/auth";
import { requireCsrfHeader } from "../middleware/csrf";
import {
  validateEmptyBody,
  validateEmptyQuery,
  validateProjectId,
} from "../middleware/validation";

const router = Router();
const projectBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
}).strict();

interface ProjectRow {
  id: string;
  name: string;
  created_at: Date;
}

// Lists only the projects owned by the authenticated account.
const listProjects: RequestHandler = asyncHandler(async function listProjects(request, response) {
  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<ProjectRow>(
    "SELECT id, name, created_at FROM projects WHERE user_id = $1 ORDER BY created_at DESC",
    [authContext.userId],
  );
  response.status(200).json({ projects: result.rows });
});

// Creates a project owned by the authenticated account.
const createProject: RequestHandler = asyncHandler(async function createProject(request, response) {
  const parsedBody = projectBodySchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "Project name must be between 1 and 100 characters" });
    return;
  }

  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<ProjectRow>(
    `INSERT INTO projects (user_id, name)
     VALUES ($1, $2)
     RETURNING id, name, created_at`,
    [authContext.userId, parsedBody.data.name],
  );
  response.status(201).json({ project: result.rows[0] });
});

// Reads a project only through the matching owner or project API key.
const getProject: RequestHandler = asyncHandler(async function getProject(request, response) {
  const authContext = getAuthContext(request);
  const projectId = request.params.projectId;

  if (!authContext) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  if (authContext.type === "owner") {
    const result = await pool.query<ProjectRow>(
      "SELECT id, name, created_at FROM projects WHERE id = $1 AND user_id = $2",
      [projectId, authContext.userId],
    );

    if (!result.rows[0]) {
      response.status(404).json({ error: "Project not found" });
      return;
    }

    response.status(200).json({ project: result.rows[0] });
    return;
  }

  if (authContext.projectId !== projectId) {
    response.status(404).json({ error: "Project not found" });
    return;
  }

  const result = await pool.query<ProjectRow>(
    `SELECT p.id, p.name, p.created_at
     FROM projects AS p
     INNER JOIN api_keys AS k ON k.project_id = p.id
     WHERE p.id = $1 AND k.id = $2 AND k.revoked_at IS NULL`,
    [projectId, authContext.apiKeyId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Project not found" });
    return;
  }

  response.status(200).json({ project: result.rows[0] });
});

// Updates a project only when it belongs to the authenticated owner.
const updateProject: RequestHandler = asyncHandler(async function updateProject(request, response) {
  const parsedBody = projectBodySchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "Project name must be between 1 and 100 characters" });
    return;
  }

  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<ProjectRow>(
    `UPDATE projects
     SET name = $1
     WHERE id = $2 AND user_id = $3
     RETURNING id, name, created_at`,
    [parsedBody.data.name, request.params.projectId, authContext.userId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Project not found" });
    return;
  }

  response.status(200).json({ project: result.rows[0] });
});

// Deletes a project and its dependent data only for its owner.
const deleteProject: RequestHandler = asyncHandler(async function deleteProject(request, response) {
  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<{ id: string }>(
    "DELETE FROM projects WHERE id = $1 AND user_id = $2 RETURNING id",
    [request.params.projectId, authContext.userId],
  );

  if (!result.rows[0]) {
    response.status(404).json({ error: "Project not found" });
    return;
  }

  response.status(200).json({ id: result.rows[0].id, deleted: true });
});

// Registers the project read route that accepts either owner cookies or API keys.
router.get(
  "/:projectId",
  validateProjectId,
  validateEmptyQuery,
  validateEmptyBody,
  authenticateProject,
  getProject,
);

router.use(requireOwner);
router.get("/", validateEmptyQuery, validateEmptyBody, listProjects);
router.post("/", validateEmptyQuery, requireCsrfHeader, createProject);
router.patch("/:projectId", validateProjectId, validateEmptyQuery, requireCsrfHeader, updateProject);
router.delete(
  "/:projectId",
  validateProjectId,
  validateEmptyQuery,
  validateEmptyBody,
  requireCsrfHeader,
  deleteProject,
);

export { router as projectRouter };
