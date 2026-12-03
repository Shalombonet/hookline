// This file sets safe, disposable environment values before Vitest loads app code.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./tests/setup.ts"],
  },
});
