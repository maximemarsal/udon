import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: the built application, served as in production by its own server on a fresh
 * embedded database, driven by two people in two browser windows at once.
 *
 * `E2E_CHANNEL=chrome` uses the Chrome installed on the machine instead of Playwright's Chromium.
 */
const PORT = 4173;

export default defineConfig({
  testDir: "./tests",
  // The tests share one workspace and build on each other, in order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  // Never retried: the tests build on each other, and a retry would start again on what the failed run left.
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "fr-FR",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}) } }],
  webServer: {
    command: "node serve.mjs",
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    env: { PORT: String(PORT) },
  },
});
