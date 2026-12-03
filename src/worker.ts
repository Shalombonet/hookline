// This file runs the delivery worker as a separate Node.js process.
import pino from "pino";
import { z } from "zod";
import { config } from "./config";
import { pool } from "./db/pool";
import { startDeliveryWorker, type DeliveryWorkerHandle } from "./services/delivery";

const logger = pino({ level: config.NODE_ENV === "test" ? "silent" : "info" });

// Reads an optional project scope for safe, isolated local worker runs.
function readWorkerOptions(): { projectId?: string } {
  const argumentsList = process.argv.slice(2);

  if (argumentsList.length === 0) {
    return {};
  }

  if (argumentsList.length !== 2 || argumentsList[0] !== "--project-id") {
    throw new Error("Usage: npm run worker [-- --project-id <project UUID>]");
  }

  const projectId = z.string().uuid().safeParse(argumentsList[1]);

  if (!projectId.success) {
    throw new Error("The --project-id value must be a valid project UUID");
  }

  return { projectId: projectId.data };
}

// Stops claiming work, waits for current deliveries, and then closes PostgreSQL.
async function finishWorkerShutdown(worker: DeliveryWorkerHandle): Promise<void> {
  try {
    await worker.stop();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    logger.error({ errorType }, "Delivery worker stopped after an error");
    process.exitCode = 1;
  }

  try {
    await pool.end();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    logger.error({ errorType }, "Could not close the database pool");
    process.exitCode = 1;
  }
}

// Starts the loop and registers clean shutdown handlers for terminal signals.
function startWorkerProcess(): void {
  let options: { projectId?: string };

  try {
    options = readWorkerOptions();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid worker arguments";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
    return;
  }

  const worker = startDeliveryWorker(options);
  let shutdownPromise: Promise<void> | null = null;

  // Ensures repeated signals do not start overlapping shutdown routines.
  function requestShutdown(signal: string): void {
    if (shutdownPromise) {
      return;
    }

    logger.info({ signal }, "Stopping delivery worker");
    shutdownPromise = finishWorkerShutdown(worker);
  }

  // Reports an unexpected loop failure and closes the worker process cleanly.
  function handleWorkerFailure(error: unknown): void {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    logger.error({ errorType }, "Delivery worker loop failed");
    process.exitCode = 1;
    requestShutdown("worker_error");
  }

  process.once("SIGINT", () => requestShutdown("SIGINT"));
  process.once("SIGTERM", () => requestShutdown("SIGTERM"));
  void worker.done.catch(handleWorkerFailure);
  logger.info({ concurrency: config.DELIVERY_CONCURRENCY }, "Delivery worker started");
}

startWorkerProcess();
