import { defineConfig, devices } from "@playwright/test";

process.env.SLOT_GUARD_POOL = "playwright";

// The embed suite: the demo host page (demo/, vite.config.demo.ts) mounting <ArchCanvas> in view mode, on its own port.
export default defineConfig({
  testDir: "./test/e2e-embed",
  globalSetup: ["./test/setup/playwrightSlotGuard.ts"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 1 : 4,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "line",
  use: {
    baseURL: "http://localhost:4180",
    trace: process.env.CI ? "retain-on-failure" : "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "webkit-desktop",
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: {
    command: "npm run build:demo && npx vite preview --config vite.config.demo.ts",
    url: "http://localhost:4180",
    reuseExistingServer: !process.env.CI,
  },
});
