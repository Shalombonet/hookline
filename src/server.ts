// This file starts the Hookline API process.
import pino from "pino";
import { createApp } from "./app";
import { config } from "./config";
import { pool } from "./db/pool";
import { startDeliveryWorker, type DeliveryWorkerHandle } from "./services/delivery";
import type { Server } from "node:http";

const logger = pino({ level: config.NODE_ENV === "test" ? "silent" : "info" });

// Stops HTTP requests and worker claims, then waits for both to finish.
async function finishServerShutdown(
  server: Server,
  worker: DeliveryWorkerHandle | null,
): Promise<void> {
  const serverClosed = new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
  const results = await Promise.allSettled([
    serverClosed,
    worker ? worker.stop() : Promise.resolve(),
  ]);

  for (const result of results) {
    if (result.status === "rejected") {
      const errorType = result.reason instanceof Error ? result.reason.name : "UnknownError";
      logger.error({ errorType }, "A service component did not stop cleanly");
      process.exitCode = 1;
    }
  }

  try {
    await pool.end();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    logger.error({ errorType }, "Could not close the database pool");
    process.exitCode = 1;
  }
}

// Starts the HTTP server and optionally runs the delivery loop in this process.
function startServer(): void {
  const app = createApp();
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, "Hookline API is listening");
  });
  const worker = config.RUN_WORKER_IN_API ? startDeliveryWorker() : null;
  let shutdownPromise: Promise<void> | null = null;

  // Makes shutdown idempotent when several termination signals arrive.
  function requestShutdown(signal: string): void {
    if (shutdownPromise) {
      return;
    }

    logger.info({ signal }, "Shutting down Hookline API");
    shutdownPromise = finishServerShutdown(server, worker);
  }

  // Closes the API if its embedded delivery worker encounters a fatal error.
  function handleWorkerFailure(error: unknown): void {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    logger.error({ errorType }, "In-process delivery worker loop failed");
    process.exitCode = 1;
    requestShutdown("worker_error");
  }

  process.once("SIGINT", () => requestShutdown("SIGINT"));
  process.once("SIGTERM", () => requestShutdown("SIGTERM"));

  if (worker) {
    void worker.done.catch(handleWorkerFailure);
    logger.info({ concurrency: config.DELIVERY_CONCURRENCY }, "In-process delivery worker started");
  }
}

startServer();
