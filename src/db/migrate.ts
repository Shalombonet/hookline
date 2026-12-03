// This file applies numbered SQL migrations and records each successful migration.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import type { PoolClient } from "pg";
import { pool } from "./pool";

const logger = pino();
const migrationDirectory = path.resolve(process.cwd(), "migrations");
const migrationLockId = 724154321;

// Finds and sorts the numbered SQL migration files.
async function getMigrationFiles(): Promise<string[]> {
  const entries = await readdir(migrationDirectory, { withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .sort(
      (first, second) =>
        Number.parseInt(first, 10) - Number.parseInt(second, 10) ||
        first.localeCompare(second),
    );
}

// Creates the table that tracks which migrations have already succeeded.
async function createMigrationsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

// Applies one migration and records it in the same database transaction.
async function applyMigration(client: PoolClient, migrationName: string): Promise<boolean> {
  await client.query("BEGIN");

  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [migrationLockId]);
    const existing = await client.query("SELECT 1 FROM migrations WHERE name = $1", [migrationName]);

    if (existing.rows.length > 0) {
      await client.query("COMMIT");
      return false;
    }

    const migrationSql = await readFile(path.join(migrationDirectory, migrationName), "utf8");
    await client.query(migrationSql);
    await client.query("INSERT INTO migrations (name) VALUES ($1)", [migrationName]);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Runs every unapplied migration in order and always closes the database pool.
async function runMigrations(): Promise<void> {
  try {
    await createMigrationsTable();
    const migrationFiles = await getMigrationFiles();

    if (migrationFiles.length === 0) {
      throw new Error(`No numbered SQL migration files found in ${migrationDirectory}`);
    }

    for (const migrationName of migrationFiles) {
      const client = await pool.connect();

      try {
        const applied = await applyMigration(client, migrationName);

        if (applied) {
          logger.info({ migration: migrationName }, "Applied database migration");
        } else {
          logger.info({ migration: migrationName }, "Database migration already applied");
        }
      } finally {
        client.release();
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown migration error";
    logger.error({ error: message }, "Database migration failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void runMigrations();
