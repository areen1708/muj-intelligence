/** A daily copy of every table in the same private storage as the files, one per weekday, so seven days are kept.
 *  It protects against a lost or damaged database, not against losing the whole hosting account. */
import { gunzipSync, gzipSync } from "node:zlib";
import { db } from "../lib/db.ts";
import { storage } from "../lib/storage.ts";

export const backupKey = (day = new Date()) => `backups/db-${day.getUTCDay()}.json.gz`;
const tables = async () => (await db.$queryRaw<{ t: string }[]>`SELECT table_name::text t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`).map((x) => x.t);
const columns = async (t: string) => (await db.$queryRaw<{ c: string }[]>`SELECT column_name::text c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${t} AND is_generated = 'NEVER' ORDER BY ordinal_position`).map((x) => `"${x.c}"`).join(", ");

export async function backup(key = backupKey()) {
  const lines: Buffer[] = [];
  // One snapshot for all tables, so no row points at something that is missing from the copy.
  await db.$transaction(async (tx) => {
    for (const t of await tables()) for (let at = 0; ; at += 500) {
      const [r] = await tx.$queryRawUnsafe<{ j: string | null }[]>(`SELECT json_agg(x)::text j FROM (SELECT * FROM "${t}" ORDER BY ctid LIMIT 500 OFFSET ${at}) x`);
      if (!r.j) break;
      lines.push(gzipSync(JSON.stringify({ t, rows: r.j }) + "\n"));
    }
  }, { isolationLevel: "RepeatableRead", timeout: 600_000, maxWait: 30_000 });
  const data = Buffer.concat(lines); // concatenated gzip members read back as one stream
  await storage.put(key, data, "application/gzip");
  return { key, bytes: data.length };
}

/** Replaces everything in the database with the copy. */
export async function restore(key: string, from = storage) {
  const parts = gunzipSync(await from.get(key)).toString().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { t: string; rows: string }), all = await tables();
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica"); // rows arrive in any order
    await tx.$executeRawUnsafe(`TRUNCATE ${all.map((t) => `"${t}"`).join(", ")}`);
    for (const { t, rows } of parts) { if (!all.includes(t)) continue; const c = await columns(t); await tx.$executeRawUnsafe(`INSERT INTO "${t}" (${c}) SELECT ${c} FROM json_populate_recordset(NULL::"${t}", $1::json)`, rows); }
  }, { timeout: 600_000, maxWait: 30_000 });
  return parts.length;
}

/** Writes today's copy if it has not been written yet since this process started. */
let done = "";
export async function runDueBackup() {
  const today = new Date().toISOString().slice(0, 10);
  if (done === today) return;
  const r = await backup(); done = today;
  console.log(`[backup] ${r.key} written, ${Math.ceil(r.bytes / 1024)} KB`);
}
