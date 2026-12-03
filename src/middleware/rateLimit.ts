// This file defines the request limiters for account registration and login.
import rateLimit from "express-rate-limit";
import type { RequestHandler } from "express";

// Creates a rate limiter that returns the API's standard error response.
function createAccountRateLimiter(): RequestHandler {
  const windowMs = 15 * 60 * 1000;

  return rateLimit({
    windowMs,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    // Keeps rate-limit errors in the same JSON shape as other API errors.
    handler: (_request, response) => {
      response.setHeader("Retry-After", String(Math.ceil(windowMs / 1000)));
      response.status(429).json({ error: "Too many account requests; try again later" });
    },
  });
}

export const registerRateLimiter = createAccountRateLimiter();
export const loginRateLimiter = createAccountRateLimiter();
