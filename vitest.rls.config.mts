import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 90000,
    setupFiles: ["tests/setup-env.ts"],
  },
});
