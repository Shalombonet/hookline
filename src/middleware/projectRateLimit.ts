// This file limits authenticated project traffic by API key and client IP.
import rateLimit from "express-rate-limit";
import { ipKeyGenerator } from "express-rate-limit";
import type { RequestHandler, Response } from "express";

const apiKeyWindowMs = 60 * 1000;
const apiKeyRequestLimit = 100;
const ipWindowMs = 60 * 1000;
const ipRequestLimit = 300;

// Returns a 429 response with a Retry-After value.
function sendRateLimitResponse(
  response: Response,
  windowMs: number,
  error: string,
): void {
  response.setHeader("Retry-After", String(Math.ceil(windowMs / 1000)));
  response.status(429).json({ error });
}

// Limits each authenticated API key independently to 100 requests per minute.
export const apiKeyRateLimiter: RequestHandler = rateLimit({
  windowMs: apiKeyWindowMs,
  limit: apiKeyRequestLimit,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (request) => request.authContext?.type !== "api_key",
  keyGenerator: (request) => request.authContext?.type === "api_key"
    ? request.authContext.apiKeyId
    : ipKeyGenerator(request.ip ?? "unknown"),
  handler: (_request, response) =>
    sendRateLimitResponse(response, apiKeyWindowMs, "API key request limit reached"),
});

// Limits requests from one client IP to 300 project requests per minute.
export const projectIpRateLimiter: RequestHandler = rateLimit({
  windowMs: ipWindowMs,
  limit: ipRequestLimit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (request) => ipKeyGenerator(request.ip ?? "unknown"),
  handler: (_request, response) =>
    sendRateLimitResponse(response, ipWindowMs, "Client request limit reached"),
});
