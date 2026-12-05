// This file implements owner registration, login, logout, and session details.
import bcrypt from "bcrypt";
import type { RequestHandler } from "express";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { asyncHandler } from "../middleware/asyncHandler";
import { getAuthContext, requireOwner } from "../middleware/auth";
import { requireCsrfHeader } from "../middleware/csrf";
import { loginRateLimiter, registerRateLimiter } from "../middleware/rateLimit";
import { validateEmptyBody, validateEmptyQuery } from "../middleware/validation";

const router = Router();
const passwordByteLimit = 72;
const registerSchema = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z
    .string()
    .min(8)
    .max(passwordByteLimit)
    // Checks the bcrypt byte limit as well as the character limit.
    .refine((password) => Buffer.byteLength(password, "utf8") <= passwordByteLimit),
}).strict();
const loginSchema = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z
    .string()
    .min(1)
    .max(passwordByteLimit)
    // Checks the bcrypt byte limit as well as the character limit.
    .refine((password) => Buffer.byteLength(password, "utf8") <= passwordByteLimit),
}).strict();
const dummyPasswordHash = bcrypt.hash("hookline dummy login password", 12);
const sessionCookieName = "hookline_session";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: Date;
}

// Marks only the configured demo account without exposing its email configuration.
function isDemoAccount(email: string): boolean {
  return email.toLowerCase() === config.DEMO_EMAIL.toLowerCase();
}

// Issues a signed session cookie for an owner account.
function setSessionCookie(response: Parameters<RequestHandler>[1], userId: string): void {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, {
    expiresIn: "7d",
    issuer: "hookline",
  });

  response.cookie(sessionCookieName, token, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: "lax",
    path: "/",
    maxAge: sessionLifetimeMs,
  });
}

// Creates a new owner account and starts its dashboard session.
const registerOwner: RequestHandler = asyncHandler(async function registerOwner(request, response) {
  const parsedBody = registerSchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({
      error: "Use a valid email address and a password of at least 8 characters (maximum 72 UTF-8 bytes)",
    });
    return;
  }

  const passwordHash = await bcrypt.hash(parsedBody.data.password, 12);
  const result = await pool.query<UserRow>(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, password_hash, created_at`,
    [parsedBody.data.email, passwordHash],
  );
  const user = result.rows[0];

  if (!user) {
    response.status(409).json({ error: "An account with that email already exists" });
    return;
  }

  setSessionCookie(response, user.id);
  response.status(201).json({
    user: {
      id: user.id,
      email: user.email,
      created_at: user.created_at,
      is_demo_account: isDemoAccount(user.email),
    },
  });
});

// Checks account credentials and starts a dashboard session.
const loginOwner: RequestHandler = asyncHandler(async function loginOwner(request, response) {
  const parsedBody = loginSchema.safeParse(request.body);

  if (!parsedBody.success) {
    response.status(400).json({ error: "Email or password is invalid" });
    return;
  }

  const result = await pool.query<UserRow>(
    "SELECT id, email, password_hash, created_at FROM users WHERE email = $1",
    [parsedBody.data.email],
  );
  const user = result.rows[0];
  const passwordHash = user?.password_hash ?? await dummyPasswordHash;
  const passwordMatches = await bcrypt.compare(parsedBody.data.password, passwordHash);

  if (!user || !passwordMatches) {
    response.status(401).json({ error: "Email or password is incorrect" });
    return;
  }

  setSessionCookie(response, user.id);
  response.status(200).json({
    user: {
      id: user.id,
      email: user.email,
      created_at: user.created_at,
      is_demo_account: isDemoAccount(user.email),
    },
  });
});

// Clears the dashboard session cookie.
const logoutOwner: RequestHandler = (_request, response) => {
  response.clearCookie(sessionCookieName, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: "lax",
    path: "/",
  });
  response.status(200).json({ message: "Logged out" });
};

// Returns the current owner without exposing the stored password hash.
const getCurrentOwner: RequestHandler = asyncHandler(async function getCurrentOwner(request, response) {
  const authContext = getAuthContext(request);

  if (!authContext || authContext.type !== "owner") {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  const result = await pool.query<{ id: string; email: string; created_at: Date }>(
    "SELECT id, email, created_at FROM users WHERE id = $1",
    [authContext.userId],
  );
  const user = result.rows[0];

  if (!user) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  response.status(200).json({
    user: { ...user, is_demo_account: isDemoAccount(user.email) },
  });
});

// Registers the owner account routes with input checks and rate limits.
router.post("/register", validateEmptyQuery, registerRateLimiter, registerOwner);
router.post("/login", validateEmptyQuery, loginRateLimiter, loginOwner);
router.post("/logout", validateEmptyQuery, validateEmptyBody, requireOwner, requireCsrfHeader, logoutOwner);
router.get("/me", validateEmptyQuery, validateEmptyBody, requireOwner, getCurrentOwner);

export { router as authRouter };
