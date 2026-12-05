// This file validates event intake bodies, idempotency keys, and event list queries.
import { z } from "zod";

const eventTypeSchema = z.string().trim().regex(/^[a-z0-9_.-]{1,64}$/);

export const createEventSchema = z.object({
  type: eventTypeSchema,
  data: z.record(z.string(), z.unknown()).default({}),
}).strict();

export const idempotencyKeySchema = z.string().min(1).max(128);

export const listEventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  type: eventTypeSchema.optional(),
}).strict();
