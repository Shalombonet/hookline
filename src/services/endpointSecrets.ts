// This file generates and encrypts webhook signing secrets for database storage.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "../config";

const algorithm = "aes-256-gcm";
const encryptionKey = Buffer.from(config.ENCRYPTION_KEY, "hex");

// Generates a new high-entropy signing secret for one endpoint.
export function generateEndpointSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

// Encrypts a signing secret with AES-256-GCM and includes its IV and auth tag.
export function encryptEndpointSecret(secret: string): string {
  const initializationVector = randomBytes(12);
  const cipher = createCipheriv(algorithm, encryptionKey, initializationVector);
  const encryptedSecret = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const authenticationTag = cipher.getAuthTag();

  return [
    "v1",
    initializationVector.toString("hex"),
    authenticationTag.toString("hex"),
    encryptedSecret.toString("hex"),
  ].join(":");
}

// Decrypts a stored signing secret and verifies its AES-GCM authentication tag.
export function decryptEndpointSecret(encryptedSecret: string): string {
  const [version, initializationVectorHex, authenticationTagHex, ciphertextHex, ...extra] =
    encryptedSecret.split(":");

  if (
    version !== "v1" ||
    !initializationVectorHex ||
    !authenticationTagHex ||
    !ciphertextHex ||
    extra.length > 0
  ) {
    throw new Error("Stored endpoint secret has an unsupported encrypted format");
  }

  const decipher = createDecipheriv(
    algorithm,
    encryptionKey,
    Buffer.from(initializationVectorHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(authenticationTagHex, "hex"));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
}
