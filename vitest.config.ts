import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: {
      // A real origin makes jsdom's localStorage usable (about:blank is opaque).
      jsdom: { url: "http://localhost/" },
    },
    setupFiles: ["vitest.setup.ts"],
    globals: false,
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "electron/**/*.test.ts",
      "api-worker/src/**/*.test.ts",
      "playlist-worker/src/**/*.test.ts",
      "stems-service/test/**/*.test.js",
      "discord-bot/src/**/*.test.ts",
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
});
