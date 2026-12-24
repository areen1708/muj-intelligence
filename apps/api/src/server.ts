import { cfg } from "./config.ts";
import { createApp } from "./app.ts";
import { db } from "./lib/db.ts";
import { startWorkers, stopWorkers } from "./services/jobs.ts";
import { runDueSyncs } from "./services/importer.ts";
import { runDueBackup } from "./services/backup.ts";

// An import that was running when the process stopped can be started again; finished files are skipped by hash.
await db.importRun.updateMany({ where: { status: "RUNNING" }, data: { status: "INTERRUPTED", finishedAt: new Date() } });
const server = createApp().listen(cfg.API_PORT, () => console.log(`API on http://localhost:${cfg.API_PORT}`));
startWorkers();
const tick = setInterval(() => void runDueSyncs().catch((e) => console.error("[sync]", e.message)), 5 * 60_000);
// The first copy is written a few minutes after a start, then once a day.
const copy = () => void runDueBackup().catch((e) => console.error("[backup]", e.message)), first = setTimeout(copy, 3 * 60_000), daily = setInterval(copy, 60 * 60_000);
const stop = async () => { clearTimeout(first); clearInterval(daily); clearInterval(tick); server.close(); await stopWorkers(); await db.$disconnect(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
