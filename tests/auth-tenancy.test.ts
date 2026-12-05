// This file verifies account sessions, project ownership, and API key isolation.
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { pool } from "../src/db/pool";

const app = createApp();
const testEmails: string[] = [];

// Confirms that the Stage 2 schema is present before database-backed API tests run.
async function ensureSchemaIsReady(): Promise<void> {
  const result = await pool.query<{ name: string }>(
    "SELECT name FROM migrations WHERE name = $1",
    ["001_initial_schema.sql"],
  );
  expect(result.rows).toHaveLength(1);
}

// Removes only the temporary test accounts and their dependent records.
async function removeTestAccounts(): Promise<void> {
  if (testEmails.length > 0) {
    await pool.query("DELETE FROM users WHERE email = ANY($1::text[])", [testEmails]);
  }

  await pool.end();
}

// Exercises owner sessions, project CRUD, cross-owner access, and key revocation.
async function verifyTenantIsolationAndKeyLifecycle(): Promise<void> {
  const ownerA = request.agent(app);
  const ownerB = request.agent(app);
  const emailA = `stage3-a-${randomUUID()}@hookline.test`;
  const emailB = `stage3-b-${randomUUID()}@hookline.test`;
  const password = "Long-enough-password-123!";
  testEmails.push(emailA, emailB);

  const registrationA = await ownerA.post("/auth/register").send({ email: emailA, password });
  const registrationB = await ownerB.post("/auth/register").send({ email: emailB, password });

  expect(registrationA.status).toBe(201);
  expect(registrationB.status).toBe(201);
  expect(registrationA.body.user.is_demo_account).toBe(false);
  expect(registrationB.body.user.is_demo_account).toBe(false);
  expect(registrationA.headers["set-cookie"][0]).toMatch(/HttpOnly/i);

  const currentOwner = await ownerA.get("/auth/me");
  expect(currentOwner.status).toBe(200);
  expect(currentOwner.body.user.email).toBe(emailA);
  expect(currentOwner.body.user.is_demo_account).toBe(false);

  const loggedOut = await ownerA.post("/auth/logout").set("X-Requested-With", "hookline");
  expect(loggedOut.status).toBe(200);
  expect((await ownerA.get("/auth/me")).status).toBe(401);

  const failedLogin = await request(app)
    .post("/auth/login")
    .send({ email: emailA, password: "wrong-password-123" });
  expect(failedLogin.status).toBe(401);

  const loggedIn = await ownerA
    .post("/auth/login")
    .send({ email: emailA.toUpperCase(), password });
  expect(loggedIn.status).toBe(200);
  expect(loggedIn.body.user.is_demo_account).toBe(false);
  expect((await ownerA.get("/auth/me")).status).toBe(200);

  const projectAResponse = await ownerA
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Owner A project" });
  const projectBResponse = await ownerB
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Owner B project" });
  expect(projectAResponse.status).toBe(201);
  expect(projectBResponse.status).toBe(201);
  const projectAId = projectAResponse.body.project.id as string;
  const projectBId = projectBResponse.body.project.id as string;

  const temporaryProject = await ownerA
    .post("/projects")
    .set("X-Requested-With", "hookline")
    .send({ name: "Temporary project" });
  const temporaryProjectId = temporaryProject.body.project.id as string;
  const updatedTemporaryProject = await ownerA
    .patch(`/projects/${temporaryProjectId}`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Updated temporary project" });
  expect(updatedTemporaryProject.status).toBe(200);
  expect(updatedTemporaryProject.body.project.name).toBe("Updated temporary project");
  expect(
    (
      await ownerA
        .delete(`/projects/${temporaryProjectId}`)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(200);

  const projectsA = await ownerA.get("/projects");
  expect(projectsA.status).toBe(200);
  expect(projectsA.body.projects.map((project: { id: string }) => project.id)).toContain(projectAId);
  expect(projectsA.body.projects.map((project: { id: string }) => project.id)).not.toContain(projectBId);

  expect((await ownerA.get(`/projects/${projectBId}`)).status).toBe(404);
  expect(
    (
      await ownerA
        .patch(`/projects/${projectBId}`)
        .set("X-Requested-With", "hookline")
        .send({ name: "Stolen" })
    ).status,
  ).toBe(404);
  expect(
    (
      await ownerA
        .delete(`/projects/${projectBId}`)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(404);
  expect((await ownerB.get(`/projects/${projectBId}`)).status).toBe(200);

  const createdKeyResponse = await ownerB
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Test machine key" });
  expect(createdKeyResponse.status).toBe(201);
  const foreignKeyCreation = await ownerA
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Unauthorized machine key" });
  expect(foreignKeyCreation.status).toBe(404);

  const createdKey = createdKeyResponse.body.api_key as {
    id: string;
    key: string;
    key_prefix: string;
  };
  expect(createdKey.key).toMatch(/^hl_live_[A-Za-z0-9_-]{43}$/);
  expect(createdKey.key_prefix).toBe(createdKey.key.slice(0, 8));

  const storedHash = await pool.query<{ key_hash: string }>(
    "SELECT key_hash FROM api_keys WHERE id = $1 AND project_id = $2",
    [createdKey.id, projectBId],
  );
  expect(storedHash.rows[0].key_hash.trim()).toBe(
    createHash("sha256").update(createdKey.key).digest("hex"),
  );

  expect((await ownerA.get(`/projects/${projectBId}/api-keys`)).status).toBe(404);
  expect(
    (
      await ownerA
        .delete(`/projects/${projectBId}/api-keys/${createdKey.id}`)
        .set("X-Requested-With", "hookline")
    ).status,
  ).toBe(404);

  const listedKeys = await ownerB.get(`/projects/${projectBId}/api-keys`);
  expect(listedKeys.status).toBe(200);
  expect(listedKeys.body.api_keys[0]).toMatchObject({
    id: createdKey.id,
    key_prefix: createdKey.key_prefix,
  });
  expect(listedKeys.body.api_keys[0]).not.toHaveProperty("key");
  expect(listedKeys.body.api_keys[0]).not.toHaveProperty("key_hash");
  expect(JSON.stringify(listedKeys.body)).not.toContain(createdKey.key);

  const secondKeyResponse = await ownerB
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Second test machine key" });
  const overLimitKeyResponse = await ownerB
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Over-limit machine key" });
  expect(secondKeyResponse.status).toBe(201);
  expect(overLimitKeyResponse.status).toBe(409);

  const machineProject = await request(app)
    .get(`/projects/${projectBId}`)
    .set("Authorization", `Bearer ${createdKey.key}`);
  expect(machineProject.status).toBe(200);
  expect(machineProject.body.project.id).toBe(projectBId);

  const revokedKey = await ownerB
    .delete(`/projects/${projectBId}/api-keys/${createdKey.id}`)
    .set("X-Requested-With", "hookline");
  expect(revokedKey.status).toBe(200);
  const replacementKeyResponse = await ownerB
    .post(`/projects/${projectBId}/api-keys`)
    .set("X-Requested-With", "hookline")
    .send({ name: "Replacement test machine key" });
  expect(replacementKeyResponse.status).toBe(201);
  const rejectedKey = await request(app)
    .get(`/projects/${projectBId}`)
    .set("Authorization", `Bearer ${createdKey.key}`);
  expect(rejectedKey.status).toBe(401);
}

// Checks that the database-backed identity and tenant protections work end to end.
describe("owner and project authentication", () => {
  beforeAll(ensureSchemaIsReady);
  afterAll(removeTestAccounts);

  it("keeps projects and API keys isolated between owners", verifyTenantIsolationAndKeyLifecycle);
});
