import { defineConfig } from "vitest/config";

// Lets `vitest` run from the repo root with each package's own config (jsdom for the web app).
export default defineConfig({
  test: { projects: ["apps/*", "packages/*"] },
});
