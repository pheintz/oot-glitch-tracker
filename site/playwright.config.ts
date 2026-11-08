import { defineConfig, devices } from "@playwright/test";

/** Smoke tests against the built site (`npm run build -w site` first). */
export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: "http://localhost:4323" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run preview -- --port 4323",
    url: "http://localhost:4323",
    reuseExistingServer: !process.env.CI,
  },
});
