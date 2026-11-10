import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/physical/jurisprudence-evidence/**/*.test.ts"],
    exclude: ["node_modules", "dist", "tests/integration/**"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: {
      "@": new URL(".", import.meta.url).pathname,
    },
  },
});
