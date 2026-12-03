// This file defines the identity information added by authentication middleware.
export type AuthContext =
  | { type: "owner"; userId: string; projectId?: string }
  | { type: "api_key"; projectId: string; apiKeyId: string };
