import { defineConfig } from "@playwright/test";
/** Starts its own API on port 4100 with its own database (muj_e2e) and storage. The document service on port 8000 is shared. */
export default defineConfig({
  testDir: ".", outputDir: "../../test-results", workers: 1, timeout: 90_000, expect: { timeout: 15_000 }, reporter: [["list"]],
  use: { actionTimeout: 15_000, baseURL: "http://localhost:4100", viewport: { width: 1366, height: 860 }, screenshot: "only-on-failure" },
  webServer: [{ command: "bash infrastructure/scripts/run-ai.sh", cwd: "../..", url: "http://localhost:8000/health", reuseExistingServer: true, timeout: 60_000 }, { command: "bash tests/e2e/server.sh", cwd: "../..", url: "http://localhost:4100/api/health", reuseExistingServer: false, timeout: 90_000 }],
});
