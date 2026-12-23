import { defineConfig } from "vitest/config";
// The integration tests wipe their database, so the URL must name a *_test database.
const url = process.env.TEST_DATABASE_URL ?? "postgresql://muj:muj@localhost:5432/muj_test";
if (!/_test(\?|$)/.test(url)) throw new Error("TEST_DATABASE_URL must point to a database whose name ends in _test");
export default defineConfig({ test: { globalSetup: "./test/global.ts", include: ["test/**/*.test.ts"], fileParallelism: false, testTimeout: 60_000, hookTimeout: 120_000, env: { NODE_ENV: "test", DATABASE_URL: url, STORAGE_DIR: "./storage/test", LLM_PROVIDER: "none", CLAMSCAN_PATH: "", GOOGLE_DRIVE_API_KEY: "" } } });
