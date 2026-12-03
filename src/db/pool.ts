// This file creates the shared PostgreSQL connection pool.
import { Pool } from "pg";
import { config } from "../config";

export const pool = new Pool({
  connectionString: getDatabaseConnectionString(),
});

// Applies Docker-only host overrides while preserving Neon connection options.
function getDatabaseConnectionString(): string {
  if (!config.DATABASE_HOST && !config.DATABASE_PORT) {
    return config.DATABASE_URL;
  }

  const databaseUrl = new URL(config.DATABASE_URL);
  if (config.DATABASE_HOST) {
    databaseUrl.hostname = config.DATABASE_HOST;
  }
  if (config.DATABASE_PORT) {
    databaseUrl.port = String(config.DATABASE_PORT);
  }
  return databaseUrl.toString();
}
