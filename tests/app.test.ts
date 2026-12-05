// This file checks that the API health route responds successfully.
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";

// Requests the health route and checks its status and response body.
async function checkHealthRoute(): Promise<void> {
  const response = await request(createApp()).get("/health");

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ status: "ok", database: "ok" });
}

// Simulates a PostgreSQL outage without stopping the shared test database.
async function reportDatabaseUnavailable(): Promise<void> {
  throw new Error("test database unavailable");
}

// Confirms health checks return a clear service-unavailable status when PostgreSQL is down.
async function checkHealthDatabaseFailure(): Promise<void> {
  const response = await request(createApp(reportDatabaseUnavailable)).get("/health");

  expect(response.status).toBe(503);
  expect(response.body).toEqual({ status: "error", database: "unavailable" });
}

// Checks that unknown API paths use the standard JSON error shape.
async function checkUnknownRoute(): Promise<void> {
  const response = await request(createApp()).get("/not-a-route");

  expect(response.status).toBe(404);
  expect(response.body).toEqual({ error: "Route not found" });
}

// Confirms that the dashboard, API docs, and OpenAPI document are served from their intended paths.
async function checkDashboardAssets(): Promise<void> {
  const app = createApp();
  const page = await request(app).get("/");
  const script = await request(app).get("/app.js");
  const stylesheet = await request(app).get("/styles.css");
  const specification = await request(app).get("/openapi.yaml");
  const docs = await request(app).get("/docs/");
  const demoPage = await request(app).get("/demo/");
  const favicon = await request(app).get("/favicon.svg");

  expect(page.status).toBe(200);
  expect(page.text).toContain("Log in to Hookline");
  expect(page.text).toContain("New to Hookline?");
  expect(page.text).toContain('id="login-screen"');
  expect(page.text).toContain('id="register-screen"');
  expect(page.text).toContain('id="register-confirm-password"');
  expect(page.text).toContain("Use at least 8 characters.");
  expect(page.text).toContain('aria-label="Show password"');
  expect(page.text).toContain('pattern="[a-z0-9_.\\-]{1,64}"');
  expect(page.text).toContain("https://your-domain.com/webhooks/hookline");
  expect(page.text).toContain("Your backend webhook URL (POST).");
  expect(page.text).toContain("e.g. Email service");
  expect(page.text).toContain("Choose or type, e.g. order.paid");
  expect(page.text).toContain("e.g. order.paid");
  expect(page.text).toContain('{ "orderId": "ORD-1042" }');
  expect(page.text).toContain("All events sends every event. Choose types to filter.");
  expect(page.text).toContain("For production, send events from your backend with the project API key.");
  expect(page.text).toContain('id="event-sender-panel" class="panel" hidden');
  expect(page.text).toContain("Search by name or URL");
  expect(page.text).toContain('id="event-filter" aria-label="Filter events by type"');
  expect(page.text).not.toContain('id="event-search"');
  expect(page.text).toContain('id="delivery-filter-disclosure"');
  expect(page.text).toContain("Demo accounts use built-in receivers only.");
  expect(page.text).toContain('placeholder="At least 8 characters"');
  expect(page.text).not.toContain("brand-mark");
  expect(page.text).not.toContain("OWNER ACCOUNT");
  expect(page.text).not.toContain("calm, clear workspace");
  expect(script.status).toBe(200);
  expect(script.text).toContain("loadDashboard");
  expect(script.text).toContain("authenticatedSessionHintKey");
  expect(script.text).toContain("openDeliveryAttempts");
  expect(script.text).toContain("available_types");
  expect(script.text).toContain("delivery-filter-disclosure");
  expect(script.text).toContain("isDemoReceiverEndpoint");
  expect(script.text).toContain("Simulate failure");
  expect(script.text).toContain("Failing on purpose");
  expect(script.text).toContain("Choose an event type.");
  expect(stylesheet.status).toBe(200);
  expect(stylesheet.text).toContain("--accent: #2563eb");
  expect(stylesheet.text).toContain("--radius: 6px");
  expect(stylesheet.text).toContain("@media (max-width: 480px)");
  expect(specification.status).toBe(200);
  expect(specification.headers["content-type"]).toContain("yaml");
  expect(specification.text).toContain("openapi: 3.1.0");
  expect(docs.status).toBe(200);
  expect(docs.text).toContain("API docs");
  expect(docs.text).not.toContain("brand-mark");
  expect(demoPage.status).toBe(404);
  expect(favicon.status).toBe(200);
  expect(favicon.headers["content-type"]).toContain("image/svg+xml");
  expect(favicon.body.toString("utf8")).not.toContain(">H<");
  expect(favicon.body.toString("utf8")).toContain("#2563eb");
}

// Confirms account login rate limits return a Retry-After header.
async function checkAccountRateLimitHeader(): Promise<void> {
  const responses = [];

  for (let attempt = 0; attempt < 11; attempt += 1) {
    responses.push(await request(createApp()).post("/auth/login").send({}));
  }

  expect(responses[10].status).toBe(429);
  expect(responses[10].headers["retry-after"]).toBeTruthy();
  expect(responses[10].body).toHaveProperty("error");
}

// Gives clear feedback when registration fails password validation.
async function checkRegistrationValidationMessage(): Promise<void> {
  const response = await request(createApp())
    .post("/auth/register")
    .send({ email: "validation@example.test", password: "short" });

  expect(response.status).toBe(400);
  expect(response.body.error).toContain("at least 8 characters");
  expect(response.body.error).toContain("72 UTF-8 bytes");
}

describe("GET /health", () => {
  it("returns an ok status when PostgreSQL responds", checkHealthRoute);
  it("returns 503 when PostgreSQL is unavailable", checkHealthDatabaseFailure);
  it("returns a JSON error for unknown routes", checkUnknownRoute);
  it("serves the dashboard assets and OpenAPI contract", checkDashboardAssets);
  it("returns Retry-After when account auth requests are rate limited", checkAccountRateLimitHeader);
});

describe("POST /auth/register", () => {
  it("explains the password requirements for an invalid registration", checkRegistrationValidationMessage);
});
