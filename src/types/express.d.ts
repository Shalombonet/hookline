// This file adds the authenticated identity to Express request types.
import type { AuthContext } from "./auth";

declare global {
  namespace Express {
    interface Request {
      authContext?: AuthContext;
    }
  }
}

export {};
