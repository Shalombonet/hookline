// This file validates endpoint creation and update request bodies.
import { z } from "zod";
import { config } from "../config";

const eventTypeSchema = z.string().regex(/^[a-z0-9_.-]{1,64}$/);

// Checks URL syntax, protocol, and the production HTTPS requirement.
function validateEndpointUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      (config.NODE_ENV !== "production" || url.protocol === "https:")
    );
  } catch {
    return false;
  }
}

const endpointUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .url()
  .refine(validateEndpointUrl, "URL must use http(s), contain no credentials, and use https in production");
const descriptionSchema = z.string().trim().max(500).nullable();
const eventTypesSchema = z.array(eventTypeSchema).max(100);

export const createEndpointSchema = z.object({
  url: endpointUrlSchema,
  description: descriptionSchema.optional(),
  event_types: eventTypesSchema.default([]),
}).strict();

export const updateEndpointSchema = z
  .object({
    url: endpointUrlSchema.optional(),
    description: descriptionSchema.optional(),
    event_types: eventTypesSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one endpoint field must be provided");
