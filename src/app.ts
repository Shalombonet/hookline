// This file builds the Express application and its HTTP routes.
import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler, type Express } from "express";
import { join } from "node:path";
import helmet from "helmet";
import pino from "pino";
import { authRouter } from "./routes/auth";
import { apiKeyRouter } from "./routes/apiKeys";
import { projectRouter } from "./routes/projects";
import { v1EndpointsRouter } from "./routes/v1Endpoints";
import { v1EventsRouter } from "./routes/v1Events";
import { v1DeliveriesRouter } from "./routes/v1Deliveries";
import { demoReceiverRouter } from "./routes/demoReceiver";
import { validateEmptyBody, validateEmptyQuery } from "./middleware/validation";
import { config } from "./config";
import { pool } from "./db/pool";

const logger = pino();

// Sends the OpenAPI contract without exposing other files from the project root.
const sendOpenApi: express.RequestHandler = (_request, response, next) => {
  // Forwards file errors to the application's normal error handler.
  const handleFileError = (error?: NodeJS.ErrnoException): void => {
    if (error) {
      next(error);
    }
  };

  response.type("application/yaml").sendFile(join(process.cwd(), "openapi.yaml"), handleFileError);
};

// Checks PostgreSQL before reporting that the application is ready.
async function checkDatabaseConnection(): Promise<void> {
  await pool.query("SELECT 1");
}

// Creates a health route that returns a safe failure response when PostgreSQL is unavailable.
function createHealthHandler(
  databaseCheck: () => Promise<unknown>,
): express.RequestHandler {
  return async (_request, response) => {
    try {
      await databaseCheck();
      response.status(200).json({ status: "ok", database: "ok" });
    } catch {
      response.status(503).json({ status: "error", database: "unavailable" });
    }
  };
}

// Returns a JSON error when no API route matches the request.
const sendNotFound: express.RequestHandler = (_request, response) => {
  response.status(404).json({ error: "Route not found" });
};

// Converts request parsing failures to the API's standard error response.
const handleRequestError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const statusCode =
    typeof error === "object" && error !== null && "status" in error ? error.status : undefined;

  if (statusCode === 413) {
    response.status(413).json({ error: "Request body must not exceed 256 KB" });
    return;
  }

  if (statusCode === 400) {
    response.status(400).json({ error: "Request body is not valid JSON" });
    return;
  }

  logger.error({ errorType: error instanceof Error ? error.name : "UnknownError" }, "Request failed");
  response.status(500).json({ error: "Internal server error" });
};

// Creates the API app with safe defaults and an injectable database health check.
export function createApp(
  databaseCheck: () => Promise<unknown> = checkDatabaseConnection,
): Express {
  const app = express();

  app.set("trust proxy", config.TRUST_PROXY_HOPS);
  app.use(helmet());
  if (config.ENABLE_DEMO_RECEIVER) {
    app.use("/demo/receiver", demoReceiverRouter);
  }
  app.use(express.json({ limit: config.EVENT_PAYLOAD_LIMIT_BYTES }));
  app.use(cookieParser());

  app.get("/health", validateEmptyQuery, validateEmptyBody, createHealthHandler(databaseCheck));

  app.use("/auth", authRouter);
  app.use("/projects/:projectId/api-keys", apiKeyRouter);
  app.use("/projects", projectRouter);
  app.use("/v1/endpoints", v1EndpointsRouter);
  app.use("/v1/events", v1EventsRouter);
  app.use("/v1/deliveries", v1DeliveriesRouter);
  app.use(express.static(join(process.cwd(), "public")));
  app.get("/openapi.yaml", sendOpenApi);
  app.use(sendNotFound);
  app.use(handleRequestError);

  return app;
}
