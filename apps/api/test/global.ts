import { execFileSync } from "node:child_process";
import path from "node:path";
/** Brings the test database up to date first, so a fresh machine needs no extra step. */
export default function () {
  const root = path.resolve(import.meta.dirname, "../../.."), url = process.env.TEST_DATABASE_URL ?? "postgresql://muj:muj@localhost:5432/muj_test";
  execFileSync(path.join(root, "node_modules/.bin/prisma"), ["migrate", "deploy"], { cwd: path.join(root, "packages/database"), env: { ...process.env, DATABASE_URL: url }, stdio: ["ignore", "ignore", "inherit"] });
}
