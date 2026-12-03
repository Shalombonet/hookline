// This file checks encryption-key validation and endpoint-limit configuration.
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

// Supplies test-only values for required local secrets without reading production settings.
function getValidEnvironment(): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: "postgresql://test:test@localhost:5433/test",
    JWT_SECRET: "test-only-jwt-secret-value-long-enough",
    ENCRYPTION_KEY: "a".repeat(64),
  };
}

// Supplies valid production-only cookie, origin, and key settings for config tests.
function getProductionEnvironment(): NodeJS.ProcessEnv {
  return {
    ...getValidEnvironment(),
    NODE_ENV: "production",
    JWT_SECRET: "test-only-jwt-secret-value-long-enough",
    ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    COOKIE_SECURE: "true",
    CSRF_TRUSTED_ORIGINS: "https://hookline.example.com",
    TRUST_PROXY_HOPS: "1",
  };
}

// Confirms that valid encryption configuration uses the default endpoint cap.
function checkDefaultEndpointLimit(): void {
  const config = loadConfig(getValidEnvironment());

  expect(config.ENDPOINTS_PER_PROJECT).toBe(20);
  expect(config.DELIVERY_CONCURRENCY).toBe(10);
  expect(config.RUN_WORKER_IN_API).toBe(false);
  expect(config.DELIVERY_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
  expect(config.MAX_API_KEYS_PER_PROJECT).toBe(10);
  expect(config.EVENT_PAYLOAD_LIMIT_BYTES).toBe(256 * 1024);
  expect(config.ALLOW_LOCAL_ENDPOINTS).toBe(false);
}

// Confirms that invalid encryption keys fail with a clear configuration error.
function checkInvalidEncryptionKey(): void {
  expect(() =>
    loadConfig({ ...getValidEnvironment(), ENCRYPTION_KEY: "not-a-hex-key" }),
  ).toThrow("ENCRYPTION_KEY");
}

// Confirms worker settings can be changed through environment values.
function checkCustomWorkerSettings(): void {
  const config = loadConfig({
    ...getValidEnvironment(),
    DELIVERY_CONCURRENCY: "4",
    RUN_WORKER_IN_API: "true",
    DELIVERY_RETRY_DELAYS_MS: "100,200,300,400,500",
  });

  expect(config.DELIVERY_CONCURRENCY).toBe(4);
  expect(config.RUN_WORKER_IN_API).toBe(true);
  expect(config.DELIVERY_RETRY_DELAYS_MS).toEqual([100, 200, 300, 400, 500]);
}

// Confirms retry configuration rejects missing or invalid delay entries.
function checkInvalidRetrySchedule(): void {
  expect(() =>
    loadConfig({
      ENCRYPTION_KEY: "a".repeat(64),
      DATABASE_URL: "postgresql://test:test@localhost:5433/test",
      JWT_SECRET: "test-only-jwt-secret-value-long-enough",
      DELIVERY_RETRY_DELAYS_MS: "0,200,300,400,500",
    }),
  ).toThrow("DELIVERY_RETRY_DELAYS_MS");
}

// Confirms database and JWT credentials must be provided explicitly.
function checkRequiredSecrets(): void {
  expect(() => loadConfig({ ENCRYPTION_KEY: "a".repeat(64), JWT_SECRET: "" }))
    .toThrow("DATABASE_URL");
  expect(() =>
    loadConfig({
      DATABASE_URL: "postgresql://test:test@localhost:5433/test",
      ENCRYPTION_KEY: "a".repeat(64),
      JWT_SECRET: "too-short",
    }),
  ).toThrow("JWT_SECRET");
}

// Confirms that production accepts strong secrets and a secure allowed web origin.
function checkValidProductionConfiguration(): void {
  const config = loadConfig(getProductionEnvironment());

  expect(config.COOKIE_SECURE).toBe(true);
  expect(config.CSRF_TRUSTED_ORIGINS).toEqual(["https://hookline.example.com"]);
  expect(config.TRUST_PROXY_HOPS).toBe(1);
}

// Confirms production rejects weak keys, insecure cookies, and missing origins.
function checkWeakProductionSettings(): void {
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), JWT_SECRET: "a".repeat(40) }),
  ).toThrow("JWT_SECRET");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), ENCRYPTION_KEY: "a".repeat(64) }),
  ).toThrow("ENCRYPTION_KEY");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), COOKIE_SECURE: "false" }),
  ).toThrow("COOKIE_SECURE");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), CSRF_TRUSTED_ORIGINS: "" }),
  ).toThrow("CSRF_TRUSTED_ORIGINS");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), ALLOW_LOCAL_ENDPOINTS: "true" }),
  ).toThrow("ALLOW_LOCAL_ENDPOINTS");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), TRUST_PROXY_HOPS: "0" }),
  ).toThrow("TRUST_PROXY_HOPS");
  expect(() =>
    loadConfig({ ...getProductionEnvironment(), ENABLE_DEMO_RECEIVER: "true" }),
  ).toThrow("ENABLE_DEMO_RECEIVER");
}

describe("environment configuration", () => {
  it("uses the default endpoint limit", checkDefaultEndpointLimit);
  it("rejects an invalid encryption key", checkInvalidEncryptionKey);
  it("reads custom worker settings", checkCustomWorkerSettings);
  it("rejects an invalid retry schedule", checkInvalidRetrySchedule);
  it("requires local database and JWT secrets", checkRequiredSecrets);
  it("accepts valid production security settings", checkValidProductionConfiguration);
  it("rejects weak or incomplete production security settings", checkWeakProductionSettings);
});
