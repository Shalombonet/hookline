// This file provides a signed local receiver for delivery and retry demonstrations.
import { timingSafeEqual } from "node:crypto";
import express from "express";
import type { RequestHandler } from "express";
import { Router } from "express";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { asyncHandler } from "../middleware/asyncHandler";
import { createWebhookSignature } from "../services/delivery";
import { decryptEndpointSecret } from "../services/endpointSecrets";

const router = Router();
const endpointIdSchema = z.string().uuid();
const demoModeSchema = z.enum(["success", "fail", "slow"]);

// Reads webhook bytes before JSON parsing so HMAC verification uses the exact body.
const requireRawJsonBody = express.raw({
  type: "application/json",
  limit: config.EVENT_PAYLOAD_LIMIT_BYTES + 4096,
});

// Rejects unknown receiver modes and invalid endpoint identifiers.
const validateDemoParams: RequestHandler = (request, response, next) => {
  const endpointId = endpointIdSchema.safeParse(request.params.endpointId);
  const mode = demoModeSchema.safeParse(request.params.mode);

  if (!endpointId.success || !mode.success) {
    response.status(404).json({ error: "Demo receiver route not found" });
    return;
  }

  request.params.endpointId = endpointId.data;
  request.params.mode = mode.data;
  next();
};

// Verifies a fresh HMAC signature against the exact raw request body.
const verifyDemoSignature: RequestHandler = asyncHandler(
  async function verifyDemoSignature(request, response, next) {
    const eventId = z.string().uuid().safeParse(request.get("webhook-id"));
    const timestamp = request.get("webhook-timestamp");
    const signature = request.get("webhook-signature");
    const rawBody = Buffer.isBuffer(request.body) ? request.body : null;
    const timestampSeconds = Number(timestamp);
    const timestampAge = Math.floor(Date.now() / 1000) - timestampSeconds;

    if (
      !eventId.success ||
      !timestamp ||
      !Number.isInteger(timestampSeconds) ||
      timestampAge > 300 ||
      timestampAge < -30 ||
      !signature ||
      !/^v1=[0-9a-f]{64}$/.test(signature) ||
      !rawBody
    ) {
      response.status(401).json({ error: "A fresh signed webhook is required" });
      return;
    }

    const endpoint = await pool.query<{ secret_encrypted: string }>(
      `SELECT endpoint.secret_encrypted
       FROM endpoints AS endpoint
       INNER JOIN events AS event ON event.project_id = endpoint.project_id
       INNER JOIN deliveries AS delivery
         ON delivery.endpoint_id = endpoint.id AND delivery.event_id = event.id
       WHERE endpoint.id = $1 AND event.id = $2`,
      [request.params.endpointId, eventId.data],
    );
    const encryptedSecret = endpoint.rows[0]?.secret_encrypted;

    if (!encryptedSecret) {
      response.status(401).json({ error: "A fresh signed webhook is required" });
      return;
    }

    const expectedSignature = Buffer.from(
      createWebhookSignature(
        decryptEndpointSecret(encryptedSecret),
        timestamp,
        rawBody.toString("utf8"),
      ),
    );
    const receivedSignature = Buffer.from(signature);

    if (
      expectedSignature.length !== receivedSignature.length ||
      !timingSafeEqual(expectedSignature, receivedSignature)
    ) {
      response.status(401).json({ error: "Webhook signature is invalid" });
      return;
    }

    next();
  },
);

// Returns a fixed response for the requested demonstration mode without logging event data.
const respondToDemoWebhook: RequestHandler = (request, response) => {
  if (request.params.mode === "fail") {
    response.status(500).json({ message: "The demo receiver is failing." });
    return;
  }

  if (request.params.mode === "slow") {
    setTimeout(() => {
      response.status(200).json({ message: "The signed demo webhook was accepted." });
    }, 2000);
    return;
  }

  response.status(200).json({ message: "The signed demo webhook was accepted." });
};

router.post(
  "/:endpointId/:mode",
  validateDemoParams,
  requireRawJsonBody,
  verifyDemoSignature,
  respondToDemoWebhook,
);

export { router as demoReceiverRouter };
