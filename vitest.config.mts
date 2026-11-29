import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "server-only": path.resolve(import.meta.dirname, "tests/server-only-stub.ts"),
      "@": path.resolve(import.meta.dirname),
    },
  },
  // Two workers: the default (one per core) peaks around 3 GB on a 10-core machine.
  test: { environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 20000, maxWorkers: 2 },
});
