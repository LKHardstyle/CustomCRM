import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Database tests share one Postgres; run files sequentially for determinism.
    fileParallelism: false,
  },
});
