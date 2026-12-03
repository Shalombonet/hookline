// This file validates route parameters and empty query strings with zod.
import type { RequestHandler } from "express";
import { z } from "zod";

const uuidSchema = z.string().uuid();
const emptyQuerySchema = z.object({}).strict();
const emptyBodySchema = z.object({}).strict().optional();

// Rejects request bodies on routes that do not accept body data.
export const validateEmptyBody: RequestHandler = (request, response, next) => {
  const result = emptyBodySchema.safeParse(request.body);

  if (!result.success) {
    response.status(400).json({ error: "This route does not accept a request body" });
    return;
  }

  next();
};

// Rejects requests that include query parameters the route does not use.
export const validateEmptyQuery: RequestHandler = (request, response, next) => {
  const result = emptyQuerySchema.safeParse(request.query);

  if (!result.success) {
    response.status(400).json({ error: "This route does not accept query parameters" });
    return;
  }

  next();
};

// Rejects a project identifier unless it is a valid UUID.
export const validateProjectId: RequestHandler = (request, response, next) => {
  const result = uuidSchema.safeParse(request.params.projectId);

  if (!result.success) {
    response.status(400).json({ error: "Project id must be a valid UUID" });
    return;
  }

  request.params.projectId = result.data;
  next();
};

// Rejects an API key identifier unless it is a valid UUID.
export const validateApiKeyId: RequestHandler = (request, response, next) => {
  const result = uuidSchema.safeParse(request.params.keyId);

  if (!result.success) {
    response.status(400).json({ error: "API key id must be a valid UUID" });
    return;
  }

  request.params.keyId = result.data;
  next();
};
