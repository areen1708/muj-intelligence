import { createHash } from "node:crypto";
import { COMPLETED_STATES, DEFAULT_WEIGHTS, examName, LECTURE_CATEGORIES, type ImportanceWeights } from "@muj/shared";
import { z } from "zod";
import { db } from "../lib/db.ts";
import { notFound } from "../lib/errors.ts";
import { bestMarks, chronological, coverage, descendants, nextBest, round, startYear, topicStats, type SExam, type SQuestion, type STopic } from "./stats.ts";

const list = z.union([z.string(), z.array(z.string())]).optional().transform((v) => (v ? (Array.isArray(v) ? v : v.split(",")).filter(Boolean) : undefined));
export const filterSchema = z.object({ examTypes: list, years: list, lastYears: z.coerce.number().int().min(1).max(20).optional(), modules: list, currentSyllabusOnly: z.enum(["true", "false"]).optional(), faculty: z.string().optional() });
export type Filters = z.infer<typeof filterSchema>;

export async function weightsFor(): Promise<ImportanceWeights> {
  const s = await db.setting.findUnique({ where: { key: "importanceWeights" } });
  return { ...DEFAULT_WEIGHTS, ...((s?.value as object) ?? {}) };
}

/** Load everything the statistics need. Only public, non-duplicate, non-rejected papers are eligible. */
export async function loadBank(subjectId: string, f: Filters = {} as Filters) {
  const subject = await db.subject.findUnique({ where: { id: subjectId } });
  if (!subject) throw notFound("Subject");
  const [exams, topics, coursework, pages, dupes] = await Promise.all([
    db.examination.findMany({
      where: { subjectId, duplicateOfId: null, reviewStatus: { not: "REJECTED" }, resource: { visibility: "PUBLIC", ...(f.faculty ? { facultyName: f.faculty } : {}) }, questions: { some: {} } },
      include: { questions: { where: { reviewStatus: { not: "REJECTED" } }, include: { topics: true }, orderBy: { order: "asc" } }, resource: { select: { id: true, isDemo: true } } },
    }),
    db.topic.findMany({ where: { subjectId }, include: { module: true, _count: { select: { requiredBy: true } } }, orderBy: { order: "asc" } }),
    db.questionTopic.findMany({ where: { question: { subjectId, source: { not: "EXAM" }, reviewStatus: { not: "REJECTED" }, resource: { visibility: "PUBLIC" } } }, select: { topicId: true } }),
    db.pageTopicMapping.findMany({ where: { topic: { subjectId }, kind: "STRONG", page: { version: { currentOf: { visibility: "PUBLIC", category: { in: LECTURE_CATEGORIES as any } } } } }, select: { topicId: true, page: { select: { wordCount: true } } } }),
    db.examination.count({ where: { subjectId, duplicateOfId: { not: null } } }),
  ]);
  const cw = new Map<string, number>(); for (const c of coursework) cw.set(c.topicId, (cw.get(c.topicId) ?? 0) + 1);
  const maxYear = Math.max(0, ...exams.map((e) => startYear(e.academicYear) ?? 0));
  const eligible = exams.filter((e) => (!f.examTypes || f.examTypes.includes(e.examType ?? "OTHER")) && (!f.years || f.years.includes(e.academicYear ?? "")) && (!f.lastYears || (startYear(e.academicYear) ?? 0) > maxYear - f.lastYears));
  const sExams: SExam[] = eligible.map((e) => ({ id: e.id, label: examName(e), examType: e.examType, academicYear: e.academicYear, examDate: e.examDate, maxMarks: e.maxMarks, choiceRules: e.choiceRules as any }));
  const sQuestions: SQuestion[] = eligible.flatMap((e) => e.questions.map((q) => ({ id: q.id, examinationId: e.id, marks: q.marks, isNumerical: q.isNumerical, type: q.type, bloom: q.bloom, choiceGroup: q.choiceGroup, choiceOption: q.choiceOption, clusterId: q.clusterId, topics: q.topics.map((t) => ({ topicId: t.topicId, weight: t.weight })) })));
  const asked = new Map<string, number>(); for (const q of sQuestions) for (const t of q.topics) asked.set(t.topicId, (asked.get(t.topicId) ?? 0) + 1);
  const read = new Map<string, number>(); for (const p of pages) read.set(p.topicId, (read.get(p.topicId) ?? 0) + 2 + p.page.wordCount / 60);
  const sTopics: STopic[] = topics.map((t) => ({ id: t.id, name: t.name, parentId: t.parentId, moduleId: t.moduleId, legacy: t.legacy, dependants: t._count.requiredBy, courseworkQuestions: cw.get(t.id) ?? 0,
    // reading time of its slides at about 60 words a minute, 6 minutes per question practised (max 4), plus 8 minutes to settle in
    minutes: Math.round(Math.min(90, Math.max(12, 8 + (read.get(t.id) ?? 6) + 6 * Math.min(4, asked.get(t.id) ?? 0)))) }));
  return { subject, allExams: exams, exams: sExams, questions: sQuestions, topics: sTopics, rawTopics: topics, duplicates: dupes, hasCoursework: coursework.length > 0, hasSyllabus: topics.some((t) => t.origin !== "ADMIN") };
}
export type Bank = Awaited<ReturnType<typeof loadBank>>;

export async function subjectAnalytics(subjectId: string, f: Filters) {
  const subject = await db.subject.findUnique({ where: { id: subjectId }, select: { analyticsRevision: true } });
  if (!subject) throw notFound("Subject");
  const weights = await weightsFor();
  const key = createHash("sha1").update(JSON.stringify([f, weights])).digest("hex");
  const hit = await db.analyticsCache.findUnique({ where: { subjectId_key: { subjectId, key } } });
  if (hit?.revision === subject.analyticsRevision) return hit.payload as unknown as ReturnType<typeof build>;
  const payload = build(await loadBank(subjectId, f), weights, f);
  const row = { revision: subject.analyticsRevision, payload: payload as object, createdAt: new Date() };
  await db.analyticsCache.upsert({ where: { subjectId_key: { subjectId, key } }, create: { subjectId, key, ...row }, update: row });
  return payload;
}

function build(b: Bank, weights: ImportanceWeights, f: Filters) {
  const modules = [...new Map(b.rawTopics.filter((t) => t.module).map((t) => [t.module!.id, t.module!])).values()].sort((a, z) => +a.legacy - +z.legacy || a.number - z.number);
  let stats = topicStats(b.exams, b.questions, b.topics, weights, { hasSyllabus: b.hasSyllabus, hasCoursework: b.hasCoursework });
  if (f.modules) stats = stats.filter((s) => s.moduleId && f.modules!.includes(s.moduleId));
  if (f.currentSyllabusOnly === "true") stats = stats.filter((s) => !s.legacy);
  const order = chronological(b.exams), topicOf = new Map(b.topics.map((t) => [t.id, t]));
  const tree = descendants(b.topics);
  const cnt = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {})).map(([name, value]) => ({ name, value })).sort((a, z) => z.value - a.value);
  const clusters = new Map<string, Set<string>>();
  for (const q of b.questions) if (q.clusterId) clusters.set(q.clusterId, (clusters.get(q.clusterId) ?? new Set()).add(q.examinationId));
  const unmapped = b.questions.filter((q) => !q.topics.length), noMarks = b.questions.filter((q) => q.marks === null);
  const years = [...new Set(b.exams.map((e) => e.academicYear).filter((y): y is string => !!y))].sort();
  const gaps: string[] = [];
  if (years.length > 1) for (let y = startYear(years[0])!; y <= startYear(years.at(-1)!)!; y++) { const l = `${y}-${String((y + 1) % 100).padStart(2, "0")}`; if (!b.exams.some((e) => e.academicYear === l && e.examType === "ETE")) gaps.push(`ETE ${l}`); }
  const topLevel = stats.filter((s) => s.papers > 0).slice(0, 15);
  return {
    subject: { id: b.subject.id, code: b.subject.code, name: b.subject.name },
    summary: {
      papers: b.exams.length, questions: b.questions.length, years, // Topics outside the current syllabus are listed with their marks, but never counted as part of the syllabus.
      topics: b.topics.filter((t) => !t.legacy).length, askedTopics: ((now) => new Set(b.questions.flatMap((q) => q.topics.map((t) => t.topicId)).filter((id) => now.has(id))).size)(new Set(b.topics.filter((t) => !t.legacy).map((t) => t.id))),
      repeatedPatterns: [...clusters.values()].filter((s) => s.size >= 2).length, duplicatesIgnored: b.duplicates, demo: b.allExams.some((e) => e.resource.isDemo),
      numerical: b.questions.filter((q) => q.isNumerical).length, theory: b.questions.filter((q) => !q.isNumerical).length,
    },
    quality: { mappedPct: b.questions.length ? round((100 * (b.questions.length - unmapped.length)) / b.questions.length) : null, questionsWithoutMarks: noMarks.length, unmappedQuestions: unmapped.length,
      papersWithWarnings: b.allExams.filter((e) => e.warnings.length && e.reviewStatus !== "APPROVED").length, missingPapers: gaps, smallSample: b.exams.length < 3, hasSyllabus: b.hasSyllabus, hasCoursework: b.hasCoursework },
    exams: order.map((e) => { const r = b.allExams.find((x) => x.id === e.id)!; const qs = b.questions.filter((q) => q.examinationId === e.id); return { id: e.id, resourceId: r.resourceId, label: e.label, examType: e.examType, academicYear: e.academicYear, printedMarks: e.maxMarks, obtainable: round(bestMarks(e, qs).total), questions: qs.length, durationMinutes: r.durationMinutes }; }),
    modules: modules.map((m) => {
      const qs = b.questions.map((q) => (q.marks ?? 0) * q.topics.filter((t) => topicOf.get(t.topicId)?.moduleId === m.id).reduce((a, t) => a + t.weight, 0));
      return { id: m.id, number: m.number, title: m.title, legacy: m.legacy, marks: round(qs.reduce((a, x) => a + x, 0)), questions: qs.filter((x) => x > 0).length };
    }),
    topics: stats,
    questionTypes: cnt(b.questions.map((q) => q.type)), bloom: cnt(b.questions.map((q) => q.bloom ?? "Unknown")),
    heatmap: { exams: order.map((e) => ({ id: e.id, label: e.label })), rows: topLevel.map((s) => ({ topicId: s.topicId, name: s.name, cells: order.map((e) => { const ids = tree.get(s.topicId)!; const qs = b.questions.filter((q) => q.examinationId === e.id && q.topics.some((t) => ids.has(t.topicId))); return { examId: e.id, questions: qs.length, marks: round(qs.reduce((a, q) => a + (q.marks ?? 0) * Math.min(1, q.topics.filter((t) => ids.has(t.topicId)).reduce((x, t) => x + t.weight, 0)), 0)) }; }) })) },
    weights,
  };
}

/** Completing a parent topic completes its subtopics. */
export function expandCompleted(topics: { id: string; parentId: string | null }[], ids: Iterable<string>) {
  const tree = descendants(topics), out = new Set<string>();
  for (const id of ids) for (const d of tree.get(id) ?? []) out.add(d);
  return out;
}
export const completedTopics = async (userId: string, subjectId: string) =>
  (await db.studentProgress.findMany({ where: { userId, topic: { subjectId }, state: { in: [...COMPLETED_STATES] } }, select: { topicId: true } })).map((p) => p.topicId);

export async function coverageFor(subjectId: string, topicIds: string[], f: Filters, tryTopicId?: string) {
  const b = await loadBank(subjectId, f), done = expandCompleted(b.topics, topicIds);
  const now = coverage(b.exams, b.questions, done);
  const withExtra = tryTopicId ? coverage(b.exams, b.questions, new Set([...done, ...expandCompleted(b.topics, [tryTopicId])])) : null;
  return { ...now, completed: [...done], whatIf: withExtra && { topicId: tryTopicId, average: withExtra.average, change: round((withExtra.average ?? 0) - (now.average ?? 0)) }, next: nextBest(b.exams, b.questions, b.topics, done),
    note: "Share of past-paper marks linked to topics you marked complete, assuming you choose the best options. This is syllabus exposure, not a predicted score." };
}
