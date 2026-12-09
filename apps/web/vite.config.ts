import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:3000" },
  },
  build: { sourcemap: true },
  test: {
    environment: "jsdom",
    // Times are shown in the viewer's local time zone: tests view them from Berlin.
    env: { TZ: "Europe/Berlin" },
    include: ["test/**/*.test.tsx"],
  },
});
