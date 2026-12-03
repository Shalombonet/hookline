// This local-only script prints Hookline deliveries and optionally verifies signatures.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { loadEnvFile } from "node:process";

// Loads the local-only receiver signing secret without displaying it.
function loadReceiverEnvironment(): void {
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

    throw new Error("Unable to load local receiver settings.");
  }
}

loadReceiverEnvironment();

interface ReceiverOptions {
  port: number;
  statusCode: 200 | 500;
  secret?: string;
}

// Reads the local receiver port, response status, and optional signing secret.
function readOptions(): ReceiverOptions {
  const argumentsList = process.argv.slice(2);
  let port = 4000;
  let statusCode = 200;
  let secret = process.env.TEST_RECEIVER_SECRET;

  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];

    if (argument === "--port") {
      port = Number(argumentsList[index + 1]);
      index += 1;
    } else if (argument === "--status") {
      statusCode = Number(argumentsList[index + 1]);
      index += 1;
    } else {
      throw new Error(`Unknown receiver option: ${argument}`);
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Receiver port must be an integer from 1 to 65535");
  }

  if (statusCode !== 200 && statusCode !== 500) {
    throw new Error("Receiver status must be 200 or 500");
  }

  if (secret !== undefined && !/^whsec_[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new Error("Receiver secret must be a Hookline whsec_ secret");
  }

  return { port, statusCode, secret };
}

// Reads the raw request body so signature checks use the exact received bytes.
async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bufferChunk.length;

    if (totalBytes > 1024 * 1024) {
      throw new Error("Test receiver request body exceeds 1 MB");
    }

    chunks.push(bufferChunk);
  }

  return Buffer.concat(chunks);
}

// Checks the timestamp and HMAC signature using the raw request bytes.
function verifyRequestSignature(
  request: IncomingMessage,
  rawBody: Buffer,
  secret: string,
): boolean {
  const timestampHeader = request.headers["webhook-timestamp"];
  const signatureHeader = request.headers["webhook-signature"];

  if (
    typeof timestampHeader !== "string" ||
    typeof signatureHeader !== "string" ||
    !/^v1=[0-9a-f]{64}$/.test(signatureHeader)
  ) {
    return false;
  }

  const timestamp = Number(timestampHeader);
  const currentTime = Math.floor(Date.now() / 1000);

  if (!Number.isInteger(timestamp) || currentTime - timestamp > 300) {
    return false;
  }

  const expectedSignature = createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody.toString("utf8")}`, "utf8")
    .digest();
  const receivedSignature = Buffer.from(signatureHeader.slice(3), "hex");

  return (
    receivedSignature.length === expectedSignature.length &&
    timingSafeEqual(receivedSignature, expectedSignature)
  );
}

// Reports safe request metadata, verifies signatures, and returns the selected status.
async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: ReceiverOptions,
): Promise<void> {
  let rawBody: Buffer;

  try {
    rawBody = await readRequestBody(request);
  } catch (error) {
    const bodyWasTooLarge =
      error instanceof Error && error.message === "Test receiver request body exceeds 1 MB";
    response.writeHead(bodyWasTooLarge ? 413 : 500, { "Content-Type": "text/plain" });
    response.end(bodyWasTooLarge ? "Test receiver body is too large" : "Test receiver could not read the request");
    return;
  }

  process.stdout.write(
    `Received webhook ${request.headers["webhook-id"] ?? "without an ID"} ` +
      `(${rawBody.length} bytes, ${request.headers["content-type"] ?? "unknown content type"}).\n`,
  );

  if (options.secret) {
    const signatureIsValid = verifyRequestSignature(request, rawBody, options.secret);
    process.stdout.write(`Signature valid: ${signatureIsValid}\n`);

    if (!signatureIsValid) {
      response.writeHead(401, { "Content-Type": "text/plain" });
      response.end("Invalid webhook signature");
      return;
    }
  } else {
    process.stdout.write("Signature verification skipped; no secret was provided.\n");
  }

  const responseBody = options.statusCode === 200 ? "Hookline test receiver accepted the event" : "Test receiver failure";
  response.writeHead(options.statusCode, { "Content-Type": "text/plain" });
  response.end(responseBody);
}

// Starts the receiver on loopback so it is available only for local testing.
function startTestReceiver(): void {
  const options = readOptions();
  const server = createServer((request, response) => {
    void handleRequest(request, response, options).catch((error: unknown) => {
      const errorType = error instanceof Error ? error.name : "UnknownError";
      process.stderr.write(`Test receiver error: ${errorType}\n`);

      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain" });
        response.end("Test receiver error");
      } else {
        response.destroy();
      }
    });
  });

  server.listen(options.port, "127.0.0.1", () => {
    process.stdout.write(`Test receiver listening on http://127.0.0.1:${options.port}\n`);
  });
}

startTestReceiver();
