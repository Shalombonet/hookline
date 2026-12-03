// This file forwards rejected async route handlers to Express error handling.
import type { RequestHandler } from "express";

// Wraps an async handler so Express 4 receives any rejected errors.
export function asyncHandler(handler: RequestHandler): RequestHandler {
  // Converts async rejections into Express's next(error) flow.
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}
