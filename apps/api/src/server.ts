import { cfg } from "./config.ts";
import { createApp } from "./app.ts";
import { db } from "./lib/db.ts";
import { startWorkers, stopWorkers } from "./services/jobs.ts";
import { runDueSyncs, runFolderWatch } from "./services/importer.ts";

// An import that was running when the process stopped can be started again; finished files are skipped by hash.
await db.importRun.updateMany({ where: { status: "RUNNING" }, data: { status: "INTERRUPTED", finishedAt: new Date() } });
const server = createApp().listen(cfg.API_PORT, () => console.log(`API on http://localhost:${cfg.API_PORT}`));
startWorkers();
const tick = setInterval(() => void runDueSyncs().catch((e) => console.error("[sync]", e.message)), 5 * 60_000);
const watch = setInterval(() => void runFolderWatch().catch((e) => console.error("[folder]", e.message)), 60_000);
const stop = async () => { clearInterval(tick); clearInterval(watch); server.close(); await stopWorkers(); await db.$disconnect(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
