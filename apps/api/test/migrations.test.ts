import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { expect, it } from "vitest";
const run = promisify(execFile), dir = path.resolve(import.meta.dirname, "../../../packages/database"), base = process.env.DATABASE_URL!;
/** Applies every migration to an empty database and compares the result with schema.prisma. */
it("migrations build the schema from nothing, and can be run twice", async () => {
  const name = `muj_mig_${process.pid}_test`, url = base.replace(/\/[^/?]+(\?|$)/, `/${name}$1`), root = new pg.Client(base); await root.connect(); await root.query(`CREATE DATABASE "${name}"`);
  try {
    const env = { ...process.env, DATABASE_URL: url }, prisma = path.resolve(dir, "../../node_modules/.bin/prisma"); await run(prisma, ["migrate", "deploy"], { cwd: dir, env }); expect((await run(prisma, ["migrate", "deploy"], { cwd: dir, env })).stdout).toMatch(/No pending migrations/);
    const d = await run(prisma, ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma"], { cwd: dir, env });
    // The search indexes (HNSW, trigram) are written in SQL because Prisma's schema cannot describe them.
    expect(d.stdout.split("\n").filter((l) => /^\s+\[[-+*]\]/.test(l)).map((l) => l.trim()).sort()).toEqual(["[-] Removed index on columns (embedding)", "[-] Removed index on columns (embedding)", "[-] Removed index on columns (normalised)"]);
  } finally { await root.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); await root.end(); }
});
