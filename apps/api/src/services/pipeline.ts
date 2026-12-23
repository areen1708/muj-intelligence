/** Document processing and subject analysis. Both are idempotent: running them twice gives the same result. */
import { LECTURE_CATEGORIES } from "@muj/shared";
import { Prisma, type QuestionSource } from "@muj/database";
import { ai, type BankQuestion, type BankTopic, type PPage, type PTopic } from "../lib/ai.ts";
import { bumpAnalytics, db, saveVectors } from "../lib/db.ts";
import { storage } from "../lib/storage.ts";
import { enqueue } from "./jobs.ts";

type Stage = (s: string) => Promise<void>;
const SOURCE: Record<string, QuestionSource> = { PYQ: "EXAM", ASSIGNMENT: "ASSIGNMENT", TUTORIAL: "TUTORIAL" };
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
  const vec = await ai.embed(pages.map((p) => `${p.title ?? ""}. ${p.text}`.slice(0, 1500)));
  await saveVectors("DocumentPage", pages.map((p, i) => ({ id: p.id, vector: vec[i] })));

  const warnings: string[] = [];
  if (out.confidence < .8) warnings.push(`Low OCR confidence (${Math.round(out.confidence * 100)}%). Please review the extracted text.`);
  if (SOURCE[r.category]) { await stage("Reading questions"); warnings.push(...await saveQuestions(v.id, r, out.pages)); }
  if (r.category === "HANDOUT" && r.visibility === "PUBLIC") { await stage("Building syllabus"); warnings.push(...await saveSyllabus(r.subjectId, r.curriculumVersionId, out.pages)); }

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
  const source = SOURCE[r.category];
  if (await db.question.count({ where: { versionId, reviewStatus: "APPROVED" } })) return ["Reviewed questions were kept; text extraction was refreshed only."];
  const p = await ai.parseQuestions(pages, source), m = p.meta, warnings = [...p.warnings];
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
    await tx.question.createMany({ data: p.questions.map((q) => ({ ...q, regions: q.regions, subjectId: r.subjectId, resourceId: r.id, versionId, examinationId, source, extracted: q as object })) });
  }, TX);
  const rows = await db.question.findMany({ where: { versionId }, orderBy: { order: "asc" }, select: { id: true } });
  await saveVectors("Question", rows.map((q, i) => ({ id: q.id, vector: vecs[i] })));
  return warnings.filter((w) => !/derived from the exam date/.test(w)); // kept on the paper itself, but nothing to review
}

/** Merge a handout into the topic tree. Topics missing from the newest handout become legacy, never deleted,
 *  so historical questions keep their mapping. Admin-created topics are left alone. */
async function saveSyllabus(subjectId: string, curriculumVersionId: string | null, pages: PPage[]) {
  const s = await ai.parseSyllabus(pages);
  if (!s.modules.length) return s.warnings;
  await db.$transaction(async (tx) => {
    const seenT = new Set<string>(), seenM = new Set<string>();
    let order = 0;
    for (const m of s.modules) {
      const old = await tx.module.findFirst({ where: { subjectId, title: { equals: m.title, mode: "insensitive" } } });
      const mod = old ? await tx.module.update({ where: { id: old.id }, data: { legacy: false, curriculumVersionId, number: m.number } }) : await tx.module.create({ data: { subjectId, curriculumVersionId, number: m.number, title: m.title } });
      seenM.add(mod.id);
      const put = async (t: PTopic, parentId: string | null) => {
        const data = { name: t.name, moduleId: mod.id, parentId, order: order++, legacy: false, lectures: t.lectures };
        const row = await tx.topic.upsert({ where: { subjectId_key: { subjectId, key: t.key } }, create: { ...data, subjectId, key: t.key }, update: data });
        seenT.add(row.id);
        const keys = await ai.normalise(t.aliases.map((a) => a.alias));
        await tx.topicAlias.createMany({ data: t.aliases.map((a, i) => ({ topicId: row.id, alias: a.alias, origin: a.origin, normalised: keys[i] })), skipDuplicates: true });
        for (const c of t.children) await put(c, row.id);
      };
      for (const t of m.topics) await put(t, null);
    }
    await tx.topic.updateMany({ where: { subjectId, origin: "HANDOUT", id: { notIn: [...seenT] } }, data: { legacy: true } });
    // Official-syllabus topics that the handout does not mention stay current; their emptied modules do not.
    await tx.module.updateMany({ where: { subjectId, id: { notIn: [...seenM] }, topics: { none: { legacy: false } } }, data: { legacy: true } });
    const byName = new Map((await tx.topic.findMany({ where: { subjectId }, select: { id: true, name: true } })).map((t) => [t.name, t.id]));
    await tx.topicDependency.createMany({ data: s.dependencies.filter((d) => byName.has(d.topic) && byName.has(d.prerequisite)).map((d) => ({ topicId: byName.get(d.topic)!, prerequisiteId: byName.get(d.prerequisite)! })), skipDuplicates: true });
  }, TX);
  return s.warnings;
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

/** Same paper uploaded twice as different files (re-scan, re-export): count it once. */
async function markDuplicatePapers(subjectId: string) {
  const exams = await db.examination.findMany({ where: { subjectId, resource: { visibility: "PUBLIC" } }, include: { questions: { select: { text: true } }, resource: { select: { createdAt: true } } } });
  exams.sort((a, b) => +a.resource.createdAt - +b.resource.createdAt);
  const keys = new Map<string, Set<string>>();
  for (const e of exams) keys.set(e.id, new Set(await ai.normalise(e.questions.map((q) => q.text))));
  const originals: typeof exams = [];
  for (const e of exams) {
    const a = keys.get(e.id)!;
    const hit = a.size >= 3 && originals.find((o) => {
      const b = keys.get(o.id)!, same = [...a].filter((k) => b.has(k)).length;
      return (!e.examType || !o.examType || e.examType === o.examType) && (!e.academicYear || !o.academicYear || e.academicYear === o.academicYear) && same / Math.max(a.size, b.size) >= .8;
    });
    if (!hit) originals.push(e);
    const id = hit ? hit.id : null;
    if (e.duplicateOfId !== id) await db.examination.update({ where: { id: e.id }, data: { duplicateOfId: id } });
  }
}
