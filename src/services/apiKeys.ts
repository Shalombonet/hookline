// This file checks API keys without exposing their stored hashes.
import { createHash, timingSafeEqual } from "node:crypto";
import { pool } from "../db/pool";

export interface ActiveApiKey {
  id: string;
  project_id: string;
}

interface ApiKeyCandidate extends ActiveApiKey {
  key_hash: string;
}

// Finds an active API key by prefix and compares each candidate hash safely.
export async function findActiveApiKey(fullKey: string): Promise<ActiveApiKey | null> {
  const keyHash = createHash("sha256").update(fullKey).digest();
  const prefix = fullKey.slice(0, 8);
  const result = await pool.query<ApiKeyCandidate>(
    `SELECT id, project_id, key_hash
     FROM api_keys
     WHERE key_prefix = $1 AND revoked_at IS NULL`,
    [prefix],
  );
  let matchingKey: ActiveApiKey | null = null;

  for (const candidate of result.rows) {
    const storedHash = Buffer.from(candidate.key_hash.trim(), "hex");
    const comparableHash = storedHash.length === keyHash.length ? storedHash : Buffer.alloc(keyHash.length);
    const hashesMatch = timingSafeEqual(comparableHash, keyHash) && storedHash.length === keyHash.length;

    if (hashesMatch) {
      matchingKey = { id: candidate.id, project_id: candidate.project_id };
    }
  }

  return matchingKey;
}

// Marks an API key as used only while it is still active in its project.
export async function markApiKeyUsed(apiKeyId: string, projectId: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE api_keys
     SET last_used_at = now()
     WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL
     RETURNING id`,
    [apiKeyId, projectId],
  );

  return result.rows.length > 0;
}
