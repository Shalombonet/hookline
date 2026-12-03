// This file configures temporary encryption and endpoint-limit values for tests.
import { randomBytes } from "node:crypto";

process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.ENDPOINTS_PER_PROJECT = "5";
process.env.NODE_ENV = "development";
process.env.ALLOW_LOCAL_ENDPOINTS = "true";
process.env.ENABLE_DEMO_RECEIVER = "true";
process.env.MAX_API_KEYS_PER_PROJECT = "2";
