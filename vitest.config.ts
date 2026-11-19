import { defineConfig, configDefaults } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    server: {
      deps: {
        external: [/^node:sqlite$/],
      },
    },
    exclude: [...configDefaults.exclude, "tests/physical/**", "e2e/**"],
  },
  resolve: { alias: { "@": new URL(".", import.meta.url).pathname } },
});
