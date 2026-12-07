import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",

  use: {
    baseURL,
    headless: true,
    // Capture screenshots and traces only on failure
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },

  // Use the production build served by `vite preview`.
  // In CI, `npm run build` runs before this step so dist/ already exists.
  // Locally, run `npm run build` once before running `npx playwright test`.
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },

  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
