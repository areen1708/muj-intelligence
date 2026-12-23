/** Durable job queue on Postgres (FOR UPDATE SKIP LOCKED).
 *  A running job refreshes `heartbeat`; if the process dies the heartbeat goes stale and another worker picks it up. */
import { db } from "../lib/db.ts";
import { cfg } from "../config.ts";
import { HttpError } from "../lib/errors.ts";
import { analyseSubject, processDocument } from "./pipeline.ts";

const STALE_S = 90;
let stopping = false, wake: (() => void) | null = null;
const active = new Set<Promise<void>>();

export async function enqueue(type: "PROCESS_DOCUMENT" | "ANALYSE_SUBJECT", ref: { versionId?: string; subjectId?: string }) {
  if (type === "ANALYSE_SUBJECT") { // many uploads collapse into one analysis
    const q = await db.processingJob.findFirst({ where: { type, subjectId: ref.subjectId, status: "QUEUED" } });
    if (q) return q;
  }
  const j = await db.processingJob.create({ data: { type, ...ref } });
  wake?.();
  return j;
}

async function claim(): Promise<string | null> {
  // Documents first, and never analyse a subject while its documents are still being processed.
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE "ProcessingJob" SET status = 'RUNNING', heartbeat = now(), attempts = attempts + 1, error = NULL
    WHERE id = (
      SELECT j.id FROM "ProcessingJob" j
      WHERE ((j.status = 'QUEUED' AND j."runAfter" <= now()) OR (j.status = 'RUNNING' AND j.heartbeat < now() - make_interval(secs => ${STALE_S})))
        AND (j.type <> 'ANALYSE_SUBJECT' OR (
          NOT EXISTS (SELECT 1 FROM "ProcessingJob" p WHERE p.type = 'PROCESS_DOCUMENT' AND p."subjectId" = j."subjectId" AND (p.status = 'RUNNING' OR (p.status = 'QUEUED' AND p."runAfter" <= now())))
          AND NOT EXISTS (SELECT 1 FROM "ProcessingJob" r WHERE r.type = 'ANALYSE_SUBJECT' AND r."subjectId" = j."subjectId" AND r.id <> j.id AND r.status = 'RUNNING' AND r.heartbeat >= now() - make_interval(secs => ${STALE_S}))))
      ORDER BY (j.type = 'ANALYSE_SUBJECT'), j."createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  return rows[0]?.id ?? null;
}

async function run(id: string) {
  const job = await db.processingJob.findUniqueOrThrow({ where: { id } });
  const beat = setInterval(() => void db.processingJob.updateMany({ where: { id }, data: { heartbeat: new Date() } }).catch(() => {}), 15_000);
  const stage = async (s: string) => { await db.processingJob.update({ where: { id }, data: { stage: s, heartbeat: new Date() } }); };
  try {
    if (job.attempts > job.maxAttempts) throw new HttpError(422, "GAVE_UP", "The worker stopped repeatedly while processing this item");
    if (job.type === "PROCESS_DOCUMENT") await processDocument(job.versionId!, stage);
    else await analyseSubject(job.subjectId!, stage);
    await db.processingJob.update({ where: { id }, data: { status: "DONE", stage: "Done", finishedAt: new Date() } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // A bad document will not get better; an unreachable service might.
    const permanent = e instanceof HttpError && e.status === 422;
    const retry = !permanent && job.attempts < job.maxAttempts;
    await db.processingJob.updateMany({ where: { id }, data: { status: retry ? "QUEUED" : "FAILED", error: msg.slice(0, 1000), runAfter: new Date(Date.now() + 5000 * 4 ** (job.attempts - 1)), finishedAt: retry ? null : new Date() } });
    if (job.versionId && !retry) await db.resourceVersion.updateMany({ where: { id: job.versionId }, data: { status: "FAILED", statusDetail: msg.slice(0, 1000) } });
    if (!retry) console.error(`[job ${job.type}] failed: ${msg}`);
  } finally { clearInterval(beat); }
}

export async function drain() { for (let id; (id = await claim()); ) await run(id); }

export function startWorkers(n = cfg.WORKER_CONCURRENCY) {
  const loop = async () => {
    while (!stopping) {
      const id = await claim().catch((e) => { console.error("[jobs] cannot reach database:", e.message); return null; });
      if (id) await run(id).catch((e) => console.error("[jobs]", e));
      else await new Promise<void>((r) => { const t = setTimeout(r, 2000); wake = () => { clearTimeout(t); r(); }; });
    }
  };
  for (let i = 0; i < n; i++) { const p = loop(); active.add(p); }
}
export async function stopWorkers() { stopping = true; wake?.(); await Promise.race([Promise.all(active), new Promise((r) => setTimeout(r, 10_000))]); }
