import multer from "multer";
import { z } from "zod";
import { ExamType, ResourceCategory } from "@muj/database";
import { tierOf } from "@muj/shared";
import { studied } from "../lib/activity.ts";
import { canSee, atLeast, type AuthUser } from "../lib/auth.ts";
import { cfg } from "../config.ts";
import { audit, bumpAnalytics, db } from "../lib/db.ts";
import { bad, forbidden, HttpError, notFound } from "../lib/errors.ts";
import { route } from "../lib/router.ts";
import { storage } from "../lib/storage.ts";
import { subjectAnalytics, type Filters } from "../services/analytics.ts";
import { enqueue } from "../services/jobs.ts";
import { ingest, MIME, removeResource, type UploadResult } from "../services/uploads.ts";
import { questionInclude, slimQuestion } from "./academics.ts";

const T = "Documents";
export const files = multer({ storage: multer.memoryStorage(), limits: { fileSize: cfg.MAX_UPLOAD_MB * 1048576, files: 20, fields: 20 } });
/** Browsers send UTF-8 names that multer reads as latin1. */
export const fileName = (f: Express.Multer.File) => Buffer.from(f.originalname, "latin1").toString("utf8");
export async function doc(u: AuthUser, id: string) {
  const r = await db.resource.findFirst({ where: { AND: [{ id }, canSee(u)] }, include: { currentVersion: true, subject: { select: { id: true, code: true, name: true } } } });
  if (!r) throw notFound("Document"); return r; // the same answer for "missing" and "private", so ids cannot be probed
}
const ready = async (u: AuthUser, id: string) => { const r = await doc(u, id); if (!r.currentVersion) throw new HttpError(409, "NOT_READY", "This document is still being processed"); return r as typeof r & { currentVersion: NonNullable<typeof r.currentVersion> }; };
const canManage = (u: AuthUser, r: { ownerId: string | null; visibility: string }) => r.visibility === "PRIVATE" ? r.ownerId === u.id : atLeast(u, "REVIEWER") || (r.ownerId === u.id && r.visibility === "PENDING");

const year = z.string().regex(/^20\d\d-\d\d$/, "Use the form 2024-25").refine((y) => (Number(y.slice(0, 4)) + 1) % 100 === Number(y.slice(5)), "The two years must be consecutive");
const empty = <S extends z.ZodType>(s: S) => z.preprocess((v) => (v === "" ? undefined : v), s.optional());
/** Students share one disk. Checked before the body is read, so an oversized request never reaches memory. */
const quota = async (req: any, _res: unknown, next: (e?: unknown) => void) => {
  try {
    if (atLeast(req.user, "CONTRIBUTOR")) return next();
    const used = (await db.resourceVersion.aggregate({ where: { resource: { ownerId: req.user.id } }, _sum: { sizeBytes: true } }))._sum.sizeBytes ?? 0, max = cfg.STUDENT_STORAGE_MB * 1048576, size = Number(req.get("content-length"));
    if (!Number.isFinite(size)) throw new HttpError(411, "LENGTH_REQUIRED", "The size of the upload is unknown");
    next(used + size > max ? new HttpError(413, "QUOTA", `Your uploads can take at most ${cfg.STUDENT_STORAGE_MB} MB together. Delete some first.`) : undefined);
  } catch (e) { next(e); }
};
route("post", "/uploads", { tag: T, summary: "Upload documents (multipart, field `files`). Private unless your role allows sharing.", pre: [quota, files.array("files", 20)], body: z.object({ subjectId: z.string(), category: z.enum(ResourceCategory), title: empty(z.string().max(200)), examType: empty(z.enum(ExamType)), academicYear: empty(year), facultyName: empty(z.string().max(120)), visibility: z.enum(["PRIVATE", "PENDING", "PUBLIC"]).default("PRIVATE"), replaceResourceId: empty(z.string()), attribution: empty(z.string().max(300)) }) }, async ({ req, user, body }) => {
  const list = (req.files as Express.Multer.File[]) ?? []; if (!list.length) throw bad("Choose at least one file");
  if (body.replaceResourceId && list.length > 1) throw bad("Replace a document with exactly one file");
  const { attribution, ...meta } = body, out: (Partial<UploadResult> & { file: string; error?: string })[] = [];
  for (const f of list) { const file = fileName(f); try { out.push({ file, ...(await ingest(user, file, f.buffer, { ...meta, title: list.length === 1 ? meta.title : undefined, source: { connector: "manual", attribution } })) }); } catch (e) { if (list.length === 1 || !(e instanceof HttpError)) throw e; out.push({ file, error: e.message }); } }
  return out;
});
route("get", "/documents/:id", { tag: T, summary: "Document details and processing state" }, async ({ user, p }) => {
  const r = await doc(user, p.id);
  const [versions, exam, source, view] = await Promise.all([db.resourceVersion.findMany({ where: { resourceId: r.id }, orderBy: { version: "desc" }, select: { id: true, version: true, status: true, statusDetail: true, createdAt: true, originalFilename: true, sizeBytes: true, pageCount: true, jobs: { orderBy: { createdAt: "desc" }, take: 1, select: { stage: true, status: true, error: true } } } }), db.examination.findUnique({ where: { resourceId: r.id }, include: { duplicateOf: { select: { resourceId: true } } } }), db.resourceSource.findUnique({ where: { resourceId: r.id } }), db.recentView.findUnique({ where: { userId_resourceId: { userId: user.id, resourceId: r.id } } })]);
  const { ownerId, currentVersion: v, ...rest } = r;
  return { ...rest, own: ownerId === user.id, canManage: canManage(user, r), currentVersion: v && { id: v.id, version: v.version, fileType: v.fileType, pageCount: v.pageCount, ocrUsed: v.ocrUsed, extractionConfidence: v.extractionConfidence, status: v.status, statusDetail: v.statusDetail }, versions, examination: exam, source, lastPage: view?.page ?? 1 };
});
route("get", "/documents/:id/file", { tag: T, summary: "PDF rendition for the reader, or the untouched original with ?original=true", query: z.object({ original: z.enum(["true"]).optional() }) }, async ({ user, p, query, res }) => {
  const { currentVersion: v } = await ready(user, p.id), key = query.original ? v.storageKey : v.pdfKey!;
  res.set({ "Content-Type": query.original ? MIME[v.fileType] : "application/pdf", "Cache-Control": "private, max-age=3600", ETag: `"${v.id}"`, "X-Content-Type-Options": "nosniff" });
  if (query.original) res.attachment(v.originalFilename);
  res.send(await storage.get(key));
});

/** Slide list for the navigator. Priority always comes from live analytics. */
async function pagesOf(u: AuthUser, id: string) {
  const r = await ready(u, id), an = await subjectAnalytics(r.subjectId, {} as Filters), stat = new Map(an.topics.map((t) => [t.topicId, t]));
  const [pages, marks, notes] = await Promise.all([
    db.documentPage.findMany({ where: { versionId: r.currentVersion.id }, orderBy: { number: "asc" }, omit: { text: true }, include: { topicMappings: { where: { kind: "STRONG" }, include: { topic: { select: { id: true, name: true } } } }, questionMappings: { where: { status: { not: "REJECTED" }, question: { resource: canSee(u) } }, include: { question: { select: { id: true, source: true, isNumerical: true } } } }, pageProgress: { where: { userId: u.id } } } }),
    db.bookmark.findMany({ where: { userId: u.id, targetType: "PAGE", targetId: { startsWith: `${id}:` } } }), db.personalNote.findMany({ where: { userId: u.id, resourceId: id } })]);
  const bm = new Set(marks.map((b) => Number(b.targetId.split(":")[1])));
  return { r, rows: pages.map(({ topicMappings, questionMappings, pageProgress, notes: speaker, ...pg }) => {
    const ts = topicMappings.map((m) => stat.get(m.topicId)).filter((x) => !!x).sort((a, b) => b.score - a.score), best = ts.find((t) => t.papers > 0);
    const linked = questionMappings.filter((m) => m.kind === "DIRECT" || m.kind === "STRONG");
    return { ...pg, speakerNotes: speaker, topics: topicMappings.map((m) => m.topic), priority: best ? { tier: tierOf(best.score, best.papers), score: best.score, topicId: best.topicId, topic: best.name, reasons: best.reasons } : null,
      pyqs: linked.filter((m) => m.question.source === "EXAM").length, coursework: linked.filter((m) => m.question.source !== "EXAM").length, numericalQuestions: linked.filter((m) => m.question.isNumerical).length, uncertain: questionMappings.filter((m) => m.kind === "UNCERTAIN" || m.kind === "RELATED").length,
      minutes: Math.max(1, Math.round((pg.wordCount / 90 + (pg.hasFormula ? 1.5 : 0) + (pg.hasDiagram ? 1 : 0) + (pg.hasNumerical ? 2 : 0)) * 2) / 2), done: pageProgress.length > 0, bookmarked: bm.has(pg.number), note: notes.find((n) => n.page === pg.number) ?? null };
  }) };
}
route("get", "/documents/:id/pages", { tag: T, summary: "Pages with priority, links, reading time and your marks" }, async ({ user, p }) => { const { rows } = await pagesOf(user, p.id); return rows; });
route("get", "/documents/:id/important-slides", { tag: T, summary: "Slides ranked by historical importance" }, async ({ user, p }) => { const { rows } = await pagesOf(user, p.id); return rows.filter((x) => x.priority).sort((a, b) => b.priority!.score - a.priority!.score || b.pyqs - a.pyqs); });
route("get", "/documents/:id/annotations", { tag: T, summary: "Highlighted phrases with live priority, plus uncertain slide-level suggestions" }, async ({ user, p }) => {
  const r = await ready(user, p.id), an = await subjectAnalytics(r.subjectId, {} as Filters), stat = new Map(an.topics.map((t) => [t.topicId, t]));
  const [a, sug] = await Promise.all([db.annotation.findMany({ where: { versionId: r.currentVersion.id, status: { not: "REJECTED" } }, include: { page: { select: { number: true } }, topic: { select: { name: true } } }, orderBy: [{ page: { number: "asc" } }] }),
    db.questionPageMapping.findMany({ where: { page: { versionId: r.currentVersion.id }, status: { not: "REJECTED" }, kind: { in: ["UNCERTAIN", "RELATED"] }, question: { resource: canSee(user), reviewStatus: { not: "REJECTED" } } }, include: { page: { select: { number: true } }, question: { include: questionInclude } } })]);
  return { annotations: a.map(({ page: pg, topic, versionId, blockId, ...x }) => { const s = stat.get(x.topicId); return { ...x, page: pg.number, topicName: topic.name, tier: tierOf(s?.score ?? 0, s?.papers ?? 0), score: s?.score ?? 0, matchScore: x.score, papers: s?.papers ?? 0, eligiblePapers: s?.eligiblePapers ?? 0, avgMarks: s?.avgMarksPerOccurrence ?? null, maxMarks: s?.maxMarks ?? null, questions: s?.occurrences ?? 0, foundational: s?.foundational ?? false, repeatedPatterns: s?.repeatedPatterns ?? 0, lastAppeared: s?.lastAppeared ?? null }; }),
    suggestions: sug.map((s) => ({ page: s.page.number, kind: s.kind, score: s.score, question: slimQuestion(s.question) })) };
});
route("get", "/documents/:id/pages/:n/questions", { tag: T, summary: "Questions answered by one page" }, async ({ user, p }) => {
  const r = await ready(user, p.id);
  return (await db.questionPageMapping.findMany({ where: { page: { versionId: r.currentVersion.id, number: Number(p.n) || 0 }, status: { not: "REJECTED" }, question: { resource: canSee(user), reviewStatus: { not: "REJECTED" }, OR: [{ examinationId: null }, { examination: { duplicateOfId: null } }] } }, include: { question: { include: questionInclude } }, orderBy: { score: "desc" } })).map((m) => ({ kind: m.kind, score: m.score, pageId: m.pageId, status: m.status, question: slimQuestion(m.question) }));
});
route("get", "/documents/:id/questions", { tag: T, summary: "Questions extracted from this paper or assignment, with their position" }, async ({ user, p }) => { const r = await ready(user, p.id); return (await db.question.findMany({ where: { versionId: r.currentVersion.id }, include: questionInclude, orderBy: { order: "asc" } })).map(slimQuestion); });

route("post", "/documents/:id/view", { tag: T, summary: "Remember the last page read", body: z.object({ page: z.number().int().min(1) }) }, async ({ user, p, body }) => { await doc(user, p.id); const k = { userId: user.id, resourceId: p.id }; await db.recentView.upsert({ where: { userId_resourceId: k }, create: { ...k, page: body.page }, update: { page: body.page } }); return body; });
route("put", "/documents/:id/pages/:n/done", { tag: T, summary: "Mark a slide as revised", body: z.object({ done: z.boolean() }) }, async ({ user, p, body }) => {
  const r = await ready(user, p.id), pg = await db.documentPage.findUnique({ where: { versionId_number: { versionId: r.currentVersion.id, number: Number(p.n) || 0 } } }); if (!pg) throw notFound("Page");
  if (body.done) { await db.pageProgress.createMany({ data: [{ userId: user.id, pageId: pg.id }], skipDuplicates: true }); await studied(user.id); } else await db.pageProgress.deleteMany({ where: { userId: user.id, pageId: pg.id } }); return body;
});
route("patch", "/documents/:id", { tag: T, summary: "Edit details, or change who can see the document", body: z.object({ title: z.string().trim().min(1).max(200), category: z.enum(ResourceCategory), examType: z.enum(ExamType).nullable(), academicYear: year.nullable(), facultyName: z.string().max(120).nullable(), visibility: z.enum(["PRIVATE", "PENDING", "PUBLIC"]) }).partial() }, async ({ user, p, body }) => {
  const r = await doc(user, p.id); if (!canManage(user, r)) throw forbidden();
  if (body.visibility === "PUBLIC" && !atLeast(user, "REVIEWER")) throw forbidden("A reviewer has to approve this first");
  if (body.visibility && body.visibility !== r.visibility && r.ownerId === null && body.visibility === "PRIVATE") throw bad("This document has no owner, so making it private would hide it from everyone. Delete it instead.");
  await db.resource.update({ where: { id: r.id }, data: body }); await audit(user.id, "resource.update", r.id, body);
  const shared = body.visibility && (body.visibility === "PUBLIC") !== (r.visibility === "PUBLIC"), recat = body.category && body.category !== r.category;
  if (r.currentVersion && (recat || (shared && body.visibility === "PUBLIC" && (body.category ?? r.category) === "HANDOUT"))) await enqueue("PROCESS_DOCUMENT", { versionId: r.currentVersion.id, subjectId: r.subjectId });
  else if (shared) { await bumpAnalytics(r.subjectId); await enqueue("ANALYSE_SUBJECT", { subjectId: r.subjectId }); }
  return { ok: true };
});
route("delete", "/documents/:id", { tag: T, summary: "Delete a document and everything derived from it" }, async ({ user, p }) => { const r = await doc(user, p.id); if (!canManage(user, r)) throw forbidden(); await removeResource(r.id); await audit(user.id, "resource.delete", r.id, { title: r.title }); return { ok: true }; });
route("post", "/documents/:id/reprocess", { tag: T, summary: "Process again (your own document, or any shared one as reviewer)" }, async ({ user, p }) => { const r = await doc(user, p.id); if (!canManage(user, r)) throw forbidden(); const v = await db.resourceVersion.findFirstOrThrow({ where: { resourceId: r.id }, orderBy: { version: "desc" } }); if (await db.processingJob.findFirst({ where: { versionId: v.id, status: { in: ["QUEUED", "RUNNING"] } } })) return { ok: true }; await db.resourceVersion.update({ where: { id: v.id }, data: { status: "QUEUED", statusDetail: null } }); await enqueue("PROCESS_DOCUMENT", { versionId: v.id, subjectId: r.subjectId }); return { ok: true }; });
route("post", "/documents/:id/removal-requests", { tag: T, summary: "Ask for a shared document to be removed", body: z.object({ reason: z.string().trim().min(5).max(1000) }) }, async ({ user, p, body }) => { await doc(user, p.id); await db.removalRequest.create({ data: { resourceId: p.id, userId: user.id, reason: body.reason } }); return { ok: true }; });
route("get", "/documents/:id/search", { tag: T, summary: "Find text inside one document", query: z.object({ q: z.string().trim().min(2).max(100) }) }, async ({ user, p, query }) => { const r = await ready(user, p.id); return db.documentPage.findMany({ where: { versionId: r.currentVersion.id, text: { contains: query.q, mode: "insensitive" } }, select: { number: true, title: true }, orderBy: { number: "asc" } }); });
