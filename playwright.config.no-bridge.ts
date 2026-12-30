import { defineConfig, devices } from "@playwright/test";

process.env.SLOT_GUARD_POOL = "playwright";

// Specs that use the persistent WebKit context from test/e2e/helpers/webkitStorage.ts.
const COPY_FLOW_SPECS = /view-only-(copy|guarantees)\.spec\.ts$/;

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
    // One worker each: four WebKit browsers at once can exhaust a 16 GB machine, and page loads
    // then time out at 30 s. Chromium's project keeps the four.
    {
      name: "webkit-desktop",
      grep: /@view/,
      testIgnore: COPY_FLOW_SPECS,
      workers: 1,
      use: { ...devices["Desktop Safari"], serviceWorkers: "block" },
    },
    {
      name: "webkit-ipad",
      grep: /@view/,
      testIgnore: COPY_FLOW_SPECS,
      workers: 1,
      use: { ...devices["iPad Pro 11"], serviceWorkers: "block" },
    },
    // The copy-flow specs keep their copies in WebKit's private storage, which every persistent
    // context on the machine shares (see test/e2e/helpers/webkitStorage.ts). They run one at a time:
    // one worker per project, and the iPad project waits for the desktop one (so the two never run at once;
    // a failure in the desktop project therefore skips the iPad one).
    {
      name: "webkit-desktop-copy",
      testMatch: COPY_FLOW_SPECS,
      grep: /@view/,
      workers: 1,
      use: { ...devices["Desktop Safari"], serviceWorkers: "block" },
    },
    {
      name: "webkit-ipad-copy",
      testMatch: COPY_FLOW_SPECS,
      grep: /@view/,
      workers: 1,
      dependencies: ["webkit-desktop-copy"],
      use: { ...devices["iPad Pro 11"], serviceWorkers: "block" },
    },
  ],
  webServer: {
    command: "npm run build && npx vite preview",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
  },
});
