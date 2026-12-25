import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";
import { shadowCss } from "./src-web/embed/shadowCssPlugin";

export default defineConfig({
  // Vitest runs no Tailwind, so a `?shadow` sheet is empty here; test/unit/embed/shadowCssBuild.test.ts builds the real one.
  plugins: [react(), shadowCss({ passThrough: true })],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src-web"),
    },
  },
  test: {
    globals: true,
    globalSetup: ["./test/setup/slotGuard.ts"],
    env: {
      SLOT_GUARD_POOL: "vitest",
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "happy-dom",
          setupFiles: ["./test/setup.ts"],
          include: ["test/**/*.test.{ts,tsx}"],
        },
      },
    ],
  },
});
