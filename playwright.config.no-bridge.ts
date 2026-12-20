import { defineConfig, devices } from "@playwright/test";

process.env.SLOT_GUARD_POOL = "playwright";

export default defineConfig({
  testDir: "./test/e2e",
  globalSetup: ["./test/setup/playwrightSlotGuard.ts"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 1 : 4,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "line",
  use: {
    baseURL: "http://localhost:4173",
    trace: process.env.CI ? "retain-on-failure" : "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    // Every iPad browser is WebKit, so the view-mode specs (tagged @view) also run on WebKit, at a
    // desktop size and as an iPad. Playwright's WebKit can't route requests from a page a service
    // worker controls, which would bypass the offline registry fixture, so the worker is blocked;
    // offline.spec.ts lets it run where it tests it.
    {
      name: "webkit-desktop",
      grep: /@view/,
      use: { ...devices["Desktop Safari"], serviceWorkers: "block" },
    },
    {
      name: "webkit-ipad",
      grep: /@view/,
      use: { ...devices["iPad Pro 11"], serviceWorkers: "block" },
    },
  ],
  webServer: {
    command: "npm run build && npx vite preview",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
  },
});
