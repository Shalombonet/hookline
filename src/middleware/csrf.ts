// This file rejects state changes from cookie sessions without the custom request header.
import type { RequestHandler } from "express";
import { config } from "../config";
import { getAuthContext } from "./auth";

// Requires the CSRF header only when the authenticated identity is an owner cookie.
export const requireCsrfHeader: RequestHandler = (request, response, next) => {
  const authContext = getAuthContext(request);

  if (authContext?.type === "owner" && request.get("x-requested-with") !== "hookline") {
    response.status(403).json({ error: "X-Requested-With: hookline is required for cookie-authenticated changes" });
    return;
  }

  if (authContext?.type === "owner" && config.NODE_ENV === "production") {
    const origin = request.get("origin");

    if (!origin || !config.CSRF_TRUSTED_ORIGINS.includes(origin)) {
      response.status(403).json({ error: "Request origin is not allowed" });
      return;
    }
  }

  next();
};
