// This file safely rotates Hookline's local encryption and dashboard signing keys.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";
import { Pool } from "pg";

interface EndpointSecretRow {
  id: string;
  secret_encrypted: string;
}

// Marks an error message that is safe to show without exposing configuration.
class RotationError extends Error {}

// Reads simple KEY=value entries without printing any values.
function parseEnvFile(contents: string): Map<string, string> {
  const entries = new Map<string, string>();

  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);

    if (!match) {
      continue;
    }

    const key = match[1];
    const rawValue = match[2];

    if (!key || rawValue === undefined || entries.has(key)) {
      throw new RotationError("The .env file contains a duplicate or invalid setting.");
    }

    entries.set(key, parseEnvValue(rawValue));
  }

  return entries;
}

// Removes matching quotes from one .env value.
function parseEnvValue(rawValue: string): string {
  if (
    rawValue.length >= 2 &&
    ((rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'")))
  ) {
    return rawValue.slice(1, -1);
  }

  return rawValue;
}

// Replaces one setting while preserving the other .env lines.
function replaceEnvValue(contents: string, key: string, value: string): string {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const settingLine = new RegExp(`^\\s*(?:export\\s+)?${escapedKey}\\s*=`);
  const lines = contents.split(/\r?\n/);
  let replaced = false;

  const updatedLines = lines.map((line) => {
    if (!settingLine.test(line)) {
      return line;
    }

    if (replaced) {
      throw new RotationError("The .env file contains a duplicate setting.");
    }

    replaced = true;
    return `${key}=${value}`;
  });

  if (!replaced) {
    updatedLines.push(`${key}=${value}`);
  }

  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  return updatedLines.join(newline);
}

// Encrypts a signing secret using the supplied AES-256-GCM key.
function encryptSecret(secret: string, key: Buffer): string {
  const initializationVector = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, initializationVector);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);

  return [
    "v1",
    initializationVector.toString("hex"),
    cipher.getAuthTag().toString("hex"),
    ciphertext.toString("hex"),
  ].join(":");
}

// Decrypts and authenticates a stored signing secret using the supplied key.
function decryptSecret(encryptedSecret: string, key: Buffer): string {
  const [version, initializationVectorHex, authenticationTagHex, ciphertextHex, ...extra] =
    encryptedSecret.split(":");

  if (
    version !== "v1" ||
    !initializationVectorHex ||
    !authenticationTagHex ||
    !ciphertextHex ||
    extra.length > 0
  ) {
    throw new RotationError("An endpoint secret has an unsupported encrypted format.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(initializationVectorHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(authenticationTagHex, "hex"));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

// Writes a complete .env file through a temporary file before replacing it.
async function replaceEnvFile(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  const file = await open(temporaryPath, "wx", 0o600);

  try {
    await file.writeFile(contents, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }

  try {
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

// Asks for an explicit confirmation before changing the database and .env file.
async function confirmRotation(): Promise<boolean> {
  const terminal = createInterface({ input: stdin, output: stdout });

  try {
    stdout.write(
      "This will rotate ENCRYPTION_KEY and JWT_SECRET, re-encrypt stored endpoint secrets without changing their values, and sign out existing dashboard sessions.\n",
    );
    stdout.write("Stop the API and worker first. API keys and endpoint signing secrets will not be changed.\n");
    return (await terminal.question("Type ROTATE to continue: ")) === "ROTATE";
  } finally {
    terminal.close();
  }
}

// Re-encrypts endpoint secrets and updates .env as one guarded local operation.
async function rotateSecrets(): Promise<void> {
  const envPath = resolve(process.cwd(), ".env");
  const originalEnv = await readFile(envPath, "utf8");
  const envEntries = parseEnvFile(originalEnv);
  const currentEncryptionKey = envEntries.get("ENCRYPTION_KEY");
  const databaseUrl = envEntries.get("DATABASE_URL");

  if (!currentEncryptionKey || !/^[0-9a-fA-F]{64}$/.test(currentEncryptionKey)) {
    throw new RotationError(".env must contain a valid 64-character hexadecimal ENCRYPTION_KEY.");
  }

  if (!databaseUrl) {
    throw new RotationError(".env must contain DATABASE_URL.");
  }

  if (!(await confirmRotation())) {
    stdout.write("Rotation cancelled; no changes were made.\n");
    return;
  }

  const oldKey = Buffer.from(currentEncryptionKey, "hex");
  const newKey = randomBytes(32);
  const newJwtSecret = randomBytes(48).toString("base64url");
  const updatedEnv = replaceEnvValue(
    replaceEnvValue(originalEnv, "ENCRYPTION_KEY", newKey.toString("hex")),
    "JWT_SECRET",
    newJwtSecret,
  );
  const pool = new Pool({ connectionString: databaseUrl });
  let envWasReplaced = false;

  try {
    const client = await pool.connect();
    let commitWasAttempted = false;

    try {
      await client.query("BEGIN");
      const endpoints = await client.query<EndpointSecretRow>(
        `SELECT id, secret_encrypted
         FROM endpoints
         ORDER BY id
         FOR UPDATE`,
      );

      for (const endpoint of endpoints.rows) {
        const plainSecret = decryptSecret(endpoint.secret_encrypted, oldKey);
        const newEncryptedSecret = encryptSecret(plainSecret, newKey);
        await client.query(
          "UPDATE endpoints SET secret_encrypted = $1 WHERE id = $2",
          [newEncryptedSecret, endpoint.id],
        );
      }

      await replaceEnvFile(envPath, updatedEnv);
      envWasReplaced = true;
      commitWasAttempted = true;
      await client.query("COMMIT");
      stdout.write(
        `Rotation complete. Re-encrypted ${endpoints.rows.length} endpoint secret(s); no secret values were printed.\n`,
      );
    } catch (error) {
      if (commitWasAttempted) {
        throw new RotationError(
          "The database commit result is unknown. Keep services stopped and do not rerun the rotation until the database and .env are checked.",
        );
      }

      await client.query("ROLLBACK").catch(() => undefined);

      if (envWasReplaced) {
        try {
          await replaceEnvFile(envPath, originalEnv);
        } catch {
          throw new RotationError(
            "Rotation did not complete and the .env file could not be restored. Keep services stopped and contact the project maintainer.",
          );
        }
      }

      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

// Runs the local rotation and reports errors without printing credential values.
async function main(): Promise<void> {
  try {
    await rotateSecrets();
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "UnknownError";

    if (error instanceof RotationError) {
      console.error(`Secret rotation failed: ${error.message}`);
      process.exitCode = 1;
      return;
    }

    console.error(
      `Secret rotation failed (${errorName}). Check that PostgreSQL is running, the API and worker are stopped, and .env contains the key used by this database. No credential values were printed.`,
    );
    process.exitCode = 1;
  }
}

void main();
