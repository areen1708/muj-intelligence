/** Document processing and subject analysis. Both are idempotent: running them twice gives the same result. */
import { LECTURE_CATEGORIES } from "@muj/shared";
import { Prisma, type QuestionSource } from "@muj/database";
import { ai, type BankQuestion, type BankTopic, type PPage, type PTopic } from "../lib/ai.ts";
import { bumpAnalytics, db, saveVectors } from "../lib/db.ts";
import { storage } from "../lib/storage.ts";
import { enqueue } from "./jobs.ts";

type Stage = (s: string) => Promise<void>;
const SOURCE: Record<string, QuestionSource> = { PYQ: "EXAM", ASSIGNMENT: "ASSIGNMENT", TUTORIAL: "TUTORIAL" };
/** Marks a solution copied from a file, so that a new analysis can replace it. */
const PRINTED = "printed";
const TX = { timeout: 60_000, maxWait: 10_000 };

export async function processDocument(versionId: string, stage: Stage) {
  const v = await db.resourceVersion.findUniqueOrThrow({ where: { id: versionId }, include: { resource: { include: { subject: true } } } });
  const r = v.resource;
  await db.resourceVersion.update({ where: { id: v.id }, data: { status: "PROCESSING", statusDetail: null } });
  await stage("Extracting text and layout");
  const out = await ai.extract(await storage.get(v.storageKey), v.fileType);
  let pdfKey = v.storageKey;
  if (out.pdfBase64) { pdfKey = `versions/${v.id}/rendered.pdf`; await storage.put(pdfKey, Buffer.from(out.pdfBase64, "base64"), "application/pdf"); }

  await stage("Saving pages");
  await db.$transaction(async (tx) => {
    await tx.documentPage.deleteMany({ where: { versionId } });
    for (const p of out.pages) {
      const { blocks, hidden, grid, ...page } = p;
      await tx.documentPage.create({ data: { ...page, versionId, blocks: { createMany: { data: blocks.map((b) => ({ ...b, bbox: b.bbox, words: b.words })) } } } });
    }
  }, TX);
  await stage("Embedding pages");
  const pages = await db.documentPage.findMany({ where: { versionId }, select: { id: true, title: true, text: true }, orderBy: { number: "asc" } });
  const vec = await embedWhole(pages.map((p) => `${p.title ?? ""}. ${p.text}`));
  await saveVectors("DocumentPage", pages.map((p, i) => ({ id: p.id, vector: vec[i] })));

  const warnings: string[] = [];
  if (out.confidence < .8) warnings.push(`Low OCR confidence (${Math.round(out.confidence * 100)}%). Please review the extracted text.`);
  if (SOURCE[r.category]) { await stage("Reading questions"); warnings.push(...await saveQuestions(v.id, r, out.pages)); }
  else if (r.category === "SOLUTION") { await stage("Reading questions and answers"); await saveQuestions(v.id, r, out.pages); }
  if (r.category === "HANDOUT" && r.visibility === "PUBLIC") { await stage("Building syllabus"); if (!await newerHandout(r)) warnings.push(...await saveSyllabus(r.subjectId, r.curriculumVersionId, out.pages)); }

  // Only now does the new version replace the old one, so readers never see a half-processed document.
  await db.$transaction([
    db.resourceVersion.update({ where: { id: v.id }, data: { status: warnings.length ? "NEEDS_REVIEW" : "READY", statusDetail: warnings.join("\n") || null, pdfKey, pageCount: out.pageCount, ocrUsed: out.ocrUsed, extractionConfidence: out.confidence } }),
    db.resource.update({ where: { id: r.id }, data: { currentVersionId: v.id, title: (LECTURE_CATEGORIES.includes(r.category) && deckTitle(r.title, out.pages)) || r.title } }),
    db.annotation.deleteMany({ where: { version: { resourceId: r.id }, versionId: { not: v.id } } }),
    db.question.deleteMany({ where: { resourceId: r.id, versionId: { not: v.id } } }),
    db.questionPageMapping.deleteMany({ where: { page: { version: { resourceId: r.id }, versionId: { not: v.id } } } }),
    db.pageTopicMapping.deleteMany({ where: { page: { version: { resourceId: r.id }, versionId: { not: v.id } } } }),
  ]);
  await bumpAnalytics(r.subjectId);
  if (r.visibility === "PUBLIC") await enqueue("ANALYSE_SUBJECT", { subjectId: r.subjectId });
  else { // private document: analyse just this file; it never influences anyone else's data
    await stage("Linking to topics");
    const topics = await bankTopics(r.subjectId);
    const own = await bankQuestions({ resourceId: r.id });
    if (own.length) await assign(own, topics);
    await mapVersion(v.id, topics, await bankQuestions(publicBank(r.subjectId)));
  }
}

/** "CCE2202, Set 1": branches sit the same subject under their own code, often in several sets, within one exam season. */
export function paperName(title: string, printed: string | null | undefined, own: string) {
  const code = title.match(/\b[A-Z]{2,4}\d{4}\b/)?.[0] ?? printed, set = title.match(/\bset[\s-]*(\d|[A-D])\b/i)?.[1].toUpperCase();
  return [code !== own ? code : null, set && `Set ${set}`].filter(Boolean).join(", ") || null;
}
/** A deck uploaded as "ch6" gets the chapter name from its first slides: "Chapter 6: CPU Scheduling". */
export function deckTitle(title: string, pages: { title: string | null; text: string }[]) {
  const m = title.match(/^(?:ch|chap|chapter|lec|lecture|unit|module|week|l)[\s._-]*(\d{1,2})$/i); if (!m) return null;
  for (const p of pages.slice(0, 2)) { const t = (p.title ?? "").replace(/\s+/g, " ").trim(); if (t.length < 90 && new RegExp(`^(?:chapter|lecture|unit|module|week)\\s*0?${Number(m[1])}\\s*[:.–-]\\s*\\S{3}`, "i").test(t)) return t; }
  return null;
}
async function saveQuestions(versionId: string, r: { id: string; title: string; subjectId: string; category: string; examType: any; academicYear: string | null; subject: { code: string; name: string; previousCodes: string[] } }, pages: PPage[]) {
  const source = SOURCE[r.category] ?? "EXAM";
  if (await db.question.count({ where: { versionId, reviewStatus: "APPROVED" } })) return ["Reviewed questions were kept; text extraction was refreshed only."];
  const p = await ai.parseQuestions(pages, source), m = p.meta, warnings = [...p.warnings];
  // A solved paper counts as a paper only when it was read (almost) completely; loose solution notes stay plain documents.
  if (r.category === "SOLUTION" && !(p.questions.length >= 5 && m.maxMarks && Math.abs(p.obtained - m.maxMarks) <= .1 * m.maxMarks)) { await db.question.deleteMany({ where: { versionId } }); await db.examination.deleteMany({ where: { resourceId: r.id } }); return []; }
  // Other branches sit the same subject under their own code, so a paper that prints the subject's name is in the right place.
  const named = (pages[0]?.text ?? "").toLowerCase().replace(/\s+/g, " ").includes(r.subject.name.toLowerCase().replace(/s$/, ""));
  if (m.courseCode && !named && m.courseCode !== r.subject.code && !r.subject.previousCodes.includes(m.courseCode)) warnings.push(`The document prints course code ${m.courseCode} but was uploaded to ${r.subject.code}`);
  if (source === "EXAM") {
    if (m.examType && r.examType && m.examType !== r.examType) warnings.push(`Uploaded as ${r.examType} but the paper says ${m.examType}; the printed value is used`);
    if (m.academicYear && r.academicYear && m.academicYear !== r.academicYear) warnings.push(`Uploaded as ${r.academicYear} but the paper says ${m.academicYear}; the printed value is used`);
  }
  const vecs = await ai.embed(p.questions.map((q) => `${q.context ?? ""} ${q.text}`.trim()));
  await db.$transaction(async (tx) => {
    await tx.question.deleteMany({ where: { versionId } });
    let examinationId: string | null = null;
    if (source === "EXAM") {
      const data = { subjectId: r.subjectId, examType: m.examType ?? r.examType, academicYear: m.academicYear ?? r.academicYear, paper: paperName(r.title, m.courseCode, r.subject.code), examDate: m.examDate, durationMinutes: m.durationMinutes, maxMarks: m.maxMarks,
        choiceRules: p.choiceRules, sections: p.sections, extracted: m, warnings: warnings.filter((w) => !(/not found on the paper/.test(w) && ((/type/.test(w) && r.examType) || (/year/.test(w) && r.academicYear)))), duplicateOfId: null, reviewStatus: "AUTO" as const };
      examinationId = (await tx.examination.upsert({ where: { resourceId: r.id }, create: { ...data, resourceId: r.id }, update: data })).id;
    }
    await tx.question.createMany({ data: p.questions.map(({ solution, ...q }) => ({ ...q, regions: q.regions, subjectId: r.subjectId, resourceId: r.id, versionId, examinationId, source, extracted: { ...q, ...(solution && { solution }) } as object })) });
  }, TX);
  const rows = await db.question.findMany({ where: { versionId }, orderBy: { order: "asc" }, select: { id: true } });
  await saveVectors("Question", rows.map((q, i) => ({ id: q.id, vector: vecs[i] })));
  return warnings.filter((w) => !/derived from the exam date/.test(w)); // kept on the paper itself, but nothing to review
}

/** Does this first page belong to the subject itself, rather than to a related course with another code and name? */
function ownHandout(subject: { code: string; name: string; previousCodes: string[] }, firstPage: string) {
  const codes = [...firstPage.matchAll(/\b([A-Z]{2,3})\s?-?\s?(\d{4})\b/g)].map((m) => m[1] + m[2]);
  const plain = (t: string) => t.toLowerCase().replace(/&/g, "and").replace(/^.*course (name|title)\s*:/, "").replace(/[^a-z]+/g, " ").replace(/s\b/g, "").trim();
  return !codes.length || codes.some((c) => c === subject.code || subject.previousCodes.includes(c)) || firstPage.split(/[\n|]/).some((t) => plain(t) === plain(subject.name));
}
/** Last year's handout stays readable, but it must not undo the syllabus of a newer one, whichever is processed first. A handout without a year counts as the oldest. */
async function newerHandout(r: { id: string; subjectId: string; academicYear: string | null; subject: { code: string; name: string; previousCodes: string[] } }) {
  const later = await db.resource.findMany({ where: { subjectId: r.subjectId, category: "HANDOUT", visibility: "PUBLIC", id: { not: r.id }, academicYear: { gt: r.academicYear ?? "" }, currentVersion: { status: { in: ["READY", "NEEDS_REVIEW"] } } }, select: { currentVersion: { select: { pages: { where: { number: 1 }, select: { text: true } } } } } });
  return later.some((x) => ownHandout(r.subject, x.currentVersion?.pages[0]?.text ?? ""));
}

/** Merge a handout into the topic tree. Topics missing from the newest handout become legacy, never deleted,
 *  so historical questions keep their mapping. Admin-created topics are left alone. */
/** "Link Layer" in the handout is "Data Link Layer" in the official syllabus. Only when exactly one module fits; "Introduction" also stands for "Introduction to Computer Networking Concepts". */
export function sameModule<T extends { title: string }>(title: string, all: T[]): T | undefined {
  const n = (t: string) => ` ${t.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim()} `, a = n(title);
  const hits = all.filter((m) => { const b = n(m.title); return a === b; });
  if (hits.length) return hits[0];
  const near = all.filter((m) => { const b = n(m.title); return b.startsWith(a) || b.endsWith(a) || a.startsWith(b) || a.endsWith(b); });
  return near.length === 1 ? near[0] : undefined;
}
async function saveSyllabus(subjectId: string, curriculumVersionId: string | null, pages: PPage[]) {
  const s = await ai.parseSyllabus(pages);
  if (!s.modules.length) return s.warnings;
  const subject = await db.subject.findUniqueOrThrow({ where: { id: subjectId } });
  // The handout of a related course (another code) adds its topics as "outside the current syllabus": its papers can then be sorted by topic without changing what has to be studied.
  const own = ownHandout(subject, pages[0]?.text ?? "");
  await db.$transaction(async (tx) => {
    const seenT = new Set<string>(), seenM = new Set<string>();
    let order = 0;
    for (const m of s.modules) {
      // A module that has its own exact match elsewhere in the handout is not a near match for this one.
      const all = await tx.module.findMany({ where: { subjectId }, orderBy: { number: "asc" } }), taken = new Set(s.modules.filter((x) => x !== m).map((x) => x.title.toLowerCase()));
      const old = sameModule(m.title, own ? all.filter((x) => !seenM.has(x.id) && !taken.has(x.title.toLowerCase())) : all);
      const mod = old ? own ? await tx.module.update({ where: { id: old.id }, data: { legacy: false, curriculumVersionId, number: m.number } }) : old : await tx.module.create({ data: { subjectId, curriculumVersionId, number: own ? m.number : 50 + m.number, title: m.title, legacy: !own } });
      seenM.add(mod.id);
      const put = async (t: PTopic, parentId: string | null) => {
        const data = { name: t.name, moduleId: mod.id, parentId, order: order++, legacy: !own, lectures: t.lectures };
        const keys = await ai.normalise(t.aliases.map((a) => a.alias));
        // "Graph Coloring" in the handout is the "Graph colouring" that is already there, not a second topic.
        const known = await tx.topic.findFirst({ where: { subjectId, key: t.key } }) ?? await tx.topic.findFirst({ where: { subjectId, OR: [{ key: { in: keys } }, { aliases: { some: { normalised: { in: [t.key, ...keys] } } } }] }, orderBy: { order: "asc" } });
        const row = !known ? await tx.topic.create({ data: { ...data, subjectId, key: t.key } })
          : !own ? known : await tx.topic.update({ where: { id: known.id }, data: known.key === t.key ? data : { legacy: false, lectures: [...new Set([...known.lectures, ...t.lectures])].sort((a, b) => a - b) } });
        if (known && known.key !== t.key) await tx.topicAlias.createMany({ data: [{ topicId: row.id, alias: t.name, origin: "HANDOUT", normalised: t.key }], skipDuplicates: true });
        seenT.add(row.id);
        await tx.topicAlias.createMany({ data: t.aliases.map((a, i) => ({ topicId: row.id, alias: a.alias, origin: a.origin, normalised: keys[i] })), skipDuplicates: true });
        for (const c of t.children) await put(c, row.id);
      };
      for (const t of m.topics) await put(t, null);
    }
    if (!own) return;
    await tx.topic.updateMany({ where: { subjectId, origin: "HANDOUT", id: { notIn: [...seenT] } }, data: { legacy: true } });
    // Official-syllabus topics that the handout does not mention stay current; their emptied modules do not.
    await tx.module.updateMany({ where: { subjectId, id: { notIn: [...seenM] }, topics: { none: { legacy: false } } }, data: { legacy: true } });
    // One numbering: the handout's order first, then what only the official syllabus lists, then older modules.
    const place = [...seenM], rest = await tx.module.findMany({ where: { subjectId, id: { notIn: place } }, orderBy: [{ legacy: "asc" }, { number: "asc" }] });
    let n = 0; for (const id of [...place, ...rest.filter((x) => !x.legacy).map((x) => x.id)]) await tx.module.update({ where: { id }, data: { number: ++n } });
    const byName = new Map((await tx.topic.findMany({ where: { subjectId }, select: { id: true, name: true } })).map((t) => [t.name, t.id]));
    await tx.topicDependency.createMany({ data: s.dependencies.filter((d) => byName.has(d.topic) && byName.has(d.prerequisite)).map((d) => ({ topicId: byName.get(d.topic)!, prerequisiteId: byName.get(d.prerequisite)! })), skipDuplicates: true });
  }, TX);
  return s.warnings; // a related course's handout needs no review: it changed nothing that is studied
}

export async function bankTopics(subjectId: string): Promise<BankTopic[]> {
  const t = await db.topic.findMany({ where: { subjectId, status: { not: "REJECTED" } }, include: { aliases: true, module: true, prerequisites: true } });
  return t.map((x) => ({ id: x.id, name: x.name, aliases: x.aliases.map((a) => a.alias), module: x.module?.title, parentId: x.parentId, prerequisites: x.prerequisites.map((p) => p.prerequisiteId) }));
}
/** Shared question bank: public, current, not rejected and not from a duplicate paper. */
export const publicBank = (subjectId: string): Prisma.QuestionWhereInput => ({
  subjectId, reviewStatus: { not: "REJECTED" }, resource: { visibility: "PUBLIC" },
  OR: [{ examinationId: null }, { examination: { duplicateOfId: null, reviewStatus: { not: "REJECTED" } } }],
});
type BQ = BankQuestion & { manual: boolean };
async function bankQuestions(where: Prisma.QuestionWhereInput): Promise<BQ[]> {
  const q = await db.question.findMany({ where, include: { topics: { orderBy: [{ isPrimary: "desc" }, { confidence: "desc" }] } }, orderBy: [{ resourceId: "asc" }, { order: "asc" }] });
  return q.map((x) => ({ id: x.id, text: x.text, context: x.context, topicIds: x.topics.map((t) => t.topicId), primaryTopicId: x.topics.find((t) => t.isPrimary)?.topicId ?? null, manual: x.topics.some((t) => t.method === "ADMIN") }));
}
async function assign(questions: BQ[], topics: BankTopic[]) {
  const auto = questions.filter((q) => !q.manual); // reviewer decisions are never overwritten
  const res = await ai.assignTopics(auto.map(({ id, text, context }) => ({ id, text, context })), topics);
  await db.$transaction([
    db.questionTopic.deleteMany({ where: { questionId: { in: auto.map((q) => q.id) } } }),
    db.questionTopic.createMany({ data: res.flatMap((a) => a.topics.map((t) => ({ questionId: a.id, ...t }))) }),
  ]);
  const by = new Map(res.map((a) => [a.id, a.topics]));
  for (const q of auto) { const t = by.get(q.id) ?? []; q.topicIds = t.map((x) => x.topicId); q.primaryTopicId = t.find((x) => x.isPrimary)?.topicId ?? null; }
}

export async function analyseSubject(subjectId: string, stage: Stage) {
  await stage("Checking for duplicate papers");
  await markDuplicatePapers(subjectId);
  const topics = await bankTopics(subjectId);
  if (topics.length) { const v = await ai.embed(topics.map((t) => `${t.name}. ${t.module ?? ""}`)); await saveVectors("Topic", topics.map((t, i) => ({ id: t.id, vector: v[i] }))); }
  const qs = await bankQuestions(publicBank(subjectId));
  await stage("Mapping questions to topics");
  await assign(qs, topics);
  const dup = await bankQuestions({ subjectId, examination: { duplicateOfId: { not: null } }, resource: { visibility: "PUBLIC" } });
  if (dup.length) await assign(dup, topics); // still browsable by topic, but excluded from statistics

  await stage("Comparing questions");
  const { pairs, clusters } = await ai.similarities(qs.map(({ id, text, context, topicIds, primaryTopicId }) => ({ id, text, context, topicIds, primaryTopicId })), topics);
  const locked = new Set((await db.question.findMany({ where: { subjectId, cluster: { locked: true } }, select: { id: true } })).map((q) => q.id));
  await db.$transaction(async (tx) => {
    await tx.questionSimilarity.deleteMany({ where: { a: { subjectId } } });
    await tx.questionSimilarity.createMany({ data: pairs, skipDuplicates: true });
    await tx.questionCluster.deleteMany({ where: { subjectId, locked: false } });
    for (const c of clusters) {
      const ids = c.questionIds.filter((id) => !locked.has(id));
      if (ids.length < 2) continue;
      const row = await tx.questionCluster.create({ data: { subjectId, canonicalId: ids.includes(c.canonicalId) ? c.canonicalId : ids[0], label: c.label, pattern: c.pattern, confidence: c.confidence } });
      await tx.question.updateMany({ where: { id: { in: ids } }, data: { clusterId: row.id } });
    }
  }, TX);

  const docs = await db.resource.findMany({ where: { subjectId, category: { in: LECTURE_CATEGORIES as any }, currentVersionId: { not: null } }, select: { currentVersionId: true, title: true } });
  for (const [i, d] of docs.entries()) { await stage(`Annotating lectures (${i + 1}/${docs.length})`); await mapVersion(d.currentVersionId!, topics, qs); }
  await bumpAnalytics(subjectId);
}

/** Rebuild annotations and question links for one lecture version, preserving reviewer decisions. */
export async function mapVersion(versionId: string, topics: BankTopic[], questions: BQ[]) {
  const v = await db.resourceVersion.findUniqueOrThrow({ where: { id: versionId }, include: { resource: true } });
  if (!LECTURE_CATEGORIES.includes(v.resource.category)) return;
  const pages = await db.documentPage.findMany({ where: { versionId }, include: { blocks: { orderBy: { order: "asc" } } }, orderBy: { number: "asc" } });
  const m = await ai.mapDocument(pages.map((p) => ({ id: p.id, number: p.number, title: p.title, text: p.text, notes: p.notes, blocks: p.blocks.map((b) => ({ id: b.id, kind: b.kind, text: b.correctedText ?? b.text, words: b.words, bbox: b.bbox })) })), topics,
    questions.map(({ id, text, context, topicIds }) => ({ id, text, context, topicIds })));
  const kept = await db.annotation.findMany({ where: { versionId, status: { not: "AUTO" } } });
  const decided = new Set(kept.map((a) => `${a.blockId}|${a.topicId}|${a.target}`));
  const keptQ = new Set((await db.questionPageMapping.findMany({ where: { page: { versionId }, status: { not: "AUTO" } } })).map((x) => `${x.questionId}|${x.pageId}`));
  await db.$transaction([
    db.annotation.deleteMany({ where: { versionId, status: "AUTO" } }),
    db.annotation.createMany({ data: m.annotations.filter((a) => !decided.has(`${a.blockId}|${a.topicId}|${a.target}`)).map((a) => ({ ...a, versionId })) }),
    db.pageTopicMapping.deleteMany({ where: { page: { versionId } } }),
    db.pageTopicMapping.createMany({ data: m.pageTopics }),
    db.questionPageMapping.deleteMany({ where: { page: { versionId }, status: "AUTO" } }),
    db.questionPageMapping.createMany({ data: m.questionPages.filter((x) => !keptQ.has(`${x.questionId}|${x.pageId}`)) }),
  ]);
}

/** Cuts long text into overlapping pieces the embedding model can read, at most eight of them. */
export function pieces(text: string, size = 1200, overlap = 150) { const out = [text.slice(0, size)]; for (let at = size - overlap; at + overlap < text.length && out.length < 8; at += size - overlap) out.push(text.slice(at, at + size)); return out; }
/** One vector per text that stands for all of it: the normalised mean of its pieces. */
async function embedWhole(texts: string[]) {
  const parts = texts.map((t) => pieces(t)), flat = parts.flat(), vectors: number[][] = [];
  for (let i = 0; i < flat.length; i += 64) vectors.push(...await ai.embed(flat.slice(i, i + 64)));
  let at = 0;
  return parts.map((p) => { const mine = vectors.slice(at, (at += p.length)); if (mine.length === 1) return mine[0]; const sum = mine[0].map((_, k) => mine.reduce((n, v) => n + v[k], 0)), length = Math.hypot(...sum) || 1; return sum.map((x) => x / length); });
}
type Printed = { examType: string | null; academicYear: string | null };
/** Letter triples of a normalised question; unlike whole words they survive the misread letters of a poor scan. */
export function triples(key: string) { const m = new Map<string, number>(), t = ` ${key} `; for (let i = 0; i < t.length - 2; i++) { const k = t.slice(i, i + 3); m.set(k, (m.get(k) ?? 0) + 1); } return m; }
/** Whether two papers are copies of one. Different sets of one exam share up to a quarter of their questions, poor scans of the same paper still about half. */
export function samePaper(a: Printed & { questions: Map<string, number>[] }, b: Printed & { questions: Map<string, number>[] }) {
  const size = (m: Map<string, number>) => [...m.values()].reduce((x, y) => x + y, 0), n = Math.max(a.questions.length, b.questions.length); if (Math.min(a.questions.length, b.questions.length) < 3) return false;
  const like = (x: Map<string, number>, y: Map<string, number>) => { const sx = size(x), sy = size(y); if (Math.min(sx, sy) < 12) return false; let both = 0; for (const [k, v] of x) both += Math.min(v, y.get(k) ?? 0); return 2 * both / (sx + sy) >= .6; };
  const share = Math.min(a.questions.filter((x) => b.questions.some((y) => like(x, y))).length, b.questions.filter((x) => a.questions.some((y) => like(y, x))).length) / n;
  if (a.academicYear && b.academicYear && a.academicYear !== b.academicYear) return false;
  if (a.examType && b.examType && a.examType !== b.examType) return !!a.academicYear && !!b.academicYear && share >= .9; // the type was misread on one of them
  return share >= (a.examType && b.examType && a.academicYear && b.academicYear ? .4 : .6);
}
/** Same paper uploaded twice as different files (re-scan, re-export, copy with solutions): count it once, using the copy that was read best. */
async function markDuplicatePapers(subjectId: string) {
  const exams = await db.examination.findMany({ where: { subjectId, resource: { visibility: "PUBLIC" } }, include: { questions: { select: { id: true, label: true, text: true, marks: true, confidence: true, choiceGroup: true, extracted: true } }, resource: { select: { createdAt: true, category: true } } } });
  const words = new Map<string, Set<string>[]>(), prints = new Map<string, Map<string, number>[]>(), quality = new Map<string, number>();
  for (const e of exams) {
    const keys = await ai.normalise(e.questions.map((q) => q.text)); prints.set(e.id, keys.map(triples));
    words.set(e.id, keys.map((k) => new Set(k.split(" ").filter((w) => w.length > 2))));
    const complete = !(e.warnings.some((w) => /Marks not found|add up to/.test(w))) && e.questions.length > 0;
    const read = e.questions.reduce((s, q) => s + q.confidence, 0) / Math.max(1, e.questions.length);
    quality.set(e.id, Math.round(((complete ? 1 : 0) + (read > .97 ? 1 : 0)) * 10) + (e.resource.category === "SOLUTION" ? 0 : 1));
  }
  exams.sort((a, b) => quality.get(b.id)! - quality.get(a.id)! || +a.resource.createdAt - +b.resource.createdAt);
  const alike = (a: Set<string>, b: Set<string>) => a.size > 2 && b.size > 2 && [...a].filter((w) => b.has(w)).length / Math.max(a.size, b.size) >= .6;
  const originals: typeof exams = [];
  for (const e of exams) {
    const hit = originals.find((o) => samePaper({ ...e, questions: prints.get(e.id)! }, { ...o, questions: prints.get(o.id)! }));
    if (!hit) originals.push(e);
    const id = hit ? hit.id : null;
    if (e.duplicateOfId !== id) await db.examination.update({ where: { id: e.id }, data: { duplicateOfId: id } });
  }

  // Worked answers printed in a file go to every copy of the question.
  const rows: { questionId: string; content: string; citations: object }[] = [];
  for (const e of exams) for (const [i, q] of e.questions.entries()) {
    const text = (q.extracted as { solution?: string }).solution; if (!text) continue;
    const mine = words.get(e.id)![i], page = (q.extracted as { page?: number }).page;
    for (const o of exams) for (const [j, x] of o.questions.entries())
      if (x.id === q.id || (o.id !== e.id && x.text.length > 25 && alike(mine, words.get(o.id)![j]) && (o.examType === e.examType && o.academicYear === e.academicYear || x.text === q.text))) rows.push({ questionId: x.id, content: text.replace(/\s*•\s*/g, "\n- "), citations: [{ resourceId: e.resourceId, page }] });
  }
  await db.$transaction([
    db.solution.deleteMany({ where: { model: PRINTED, question: { subjectId } } }),
    db.solution.createMany({ data: rows.map((r) => ({ ...r, kind: "CONTRIBUTED", model: PRINTED, status: "APPROVED" as const })) }),
  ], TX);
}
