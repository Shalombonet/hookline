// This file reads and checks the settings the API needs to start.
import { z } from "zod";
import { loadEnvFile } from "node:process";

// Loads local settings before validation while allowing deployment environment variables.
function loadLocalEnvironmentFile(): void {
  try {
    loadEnvFile();
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return;
    }

    throw new Error("Unable to load the local .env settings file.");
  }
}

loadLocalEnvironmentFile();

// Provides the default retry schedule when no local override is configured.
export const DEFAULT_DELIVERY_RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  6 * 60 * 60_000,
] as const;

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  DATABASE_URL: z.string().min(1),
  DATABASE_HOST: z.string().default(""),
  DATABASE_PORT: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.coerce.number().int().min(1).max(65535).optional(),
  ),
  JWT_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be exactly 64 hexadecimal characters"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  CSRF_TRUSTED_ORIGINS: z
    .string()
    .default("")
    .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean)),
  ENDPOINTS_PER_PROJECT: z.coerce.number().int().min(1).max(1000).default(20),
  MAX_API_KEYS_PER_PROJECT: z.coerce.number().int().min(1).max(100).default(10),
  EVENT_PAYLOAD_LIMIT_BYTES: z.coerce.number().int().min(1024).max(10 * 1024 * 1024).default(256 * 1024),
  DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  DELIVERY_RETRY_DELAYS_MS: z
    .string()
    .default(DEFAULT_DELIVERY_RETRY_DELAYS_MS.join(","))
    .transform((value) => value.split(",").map((delay) => Number(delay)))
    .refine(
      (delays) =>
        delays.length === DEFAULT_DELIVERY_RETRY_DELAYS_MS.length &&
        delays.every((delay) => Number.isSafeInteger(delay) && delay > 0),
      "must contain exactly five positive integer delays in milliseconds",
    ),
  ALLOW_LOCAL_ENDPOINTS: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  RUN_WORKER_IN_API: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  ENABLE_DEMO_RECEIVER: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  DEMO_RECEIVER_URL: z.string().default(""),
  RENDER_EXTERNAL_URL: z.string().default(""),
  DEMO_EMAIL: z.string().email().default("hookline-demo@example.com"),
  DEMO_PASSWORD: z.string().default(""),
  ALLOW_SEED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

export type AppConfig = z.infer<typeof configSchema>;

// Checks that a production web origin is an HTTPS origin without a path or credentials.
function isProductionOrigin(origin: string): boolean {
  try {
    const parsedOrigin = new URL(origin);
    return (
      parsedOrigin.protocol === "https:" &&
      parsedOrigin.origin === origin &&
      parsedOrigin.pathname === "/" &&
      parsedOrigin.search.length === 0 &&
      parsedOrigin.hash.length === 0
    );
  } catch {
    return false;
  }
}

// Checks environment settings and explains which ones need to be fixed.
export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = configSchema.safeParse(environment);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  if (result.data.NODE_ENV === "production") {
    const problems: string[] = [];
    if (
      result.data.JWT_SECRET === "replace-with-a-private-random-secret-at-least-32-characters" ||
      new Set(result.data.JWT_SECRET).size < 12
    ) {
      problems.push("JWT_SECRET: must be a strong private value, not the example text");
    }
    if (new Set(result.data.ENCRYPTION_KEY.toLowerCase()).size < 8) {
      problems.push("ENCRYPTION_KEY: must not be a weak repeated-character value");
    }
    if (!result.data.COOKIE_SECURE) {
      problems.push("COOKIE_SECURE: must be true in production");
    }
    if (result.data.TRUST_PROXY_HOPS !== 1) {
      problems.push("TRUST_PROXY_HOPS: must be 1 for the Render reverse proxy");
    }
    if (
      result.data.CSRF_TRUSTED_ORIGINS.length === 0 ||
      !result.data.CSRF_TRUSTED_ORIGINS.every(isProductionOrigin)
    ) {
      problems.push("CSRF_TRUSTED_ORIGINS: set one or more valid HTTPS origins");
    }
    if (result.data.ALLOW_LOCAL_ENDPOINTS) {
      problems.push("ALLOW_LOCAL_ENDPOINTS: must be false in production");
    }
    if (result.data.ENABLE_DEMO_RECEIVER) {
      problems.push("ENABLE_DEMO_RECEIVER: must be false in production");
    }

    if (problems.length > 0) {
      throw new Error(`Invalid production configuration: ${problems.join("; ")}`);
    }
  }

  return result.data;
}

export const config = loadConfig();
