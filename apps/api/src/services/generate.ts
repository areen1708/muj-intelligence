/** Notes, flashcards and mock papers built from extracted material (and optionally polished by an LLM). */
import { examName } from "@muj/shared";
import { Prisma } from "@muj/database";
import { canSee, type AuthUser } from "../lib/auth.ts";
import { ai } from "../lib/ai.ts";
import { db } from "../lib/db.ts";
import { bad } from "../lib/errors.ts";
import { loadBank, subjectAnalytics, type Filters } from "./analytics.ts";
import { chronological, median } from "./stats.ts";
import { rng, solve, SOLVERS, variant } from "./solvers.ts";
import { pageLabel, questionLabel } from "./tutor.ts";

export interface Scope { subjectId: string; moduleId?: string; topicIds?: string[]; resourceId?: string; pages?: number[] }
async function topicsIn(s: Scope) {
  const all = await db.topic.findMany({ where: { subjectId: s.subjectId, status: { not: "REJECTED" }, ...(s.moduleId ? { moduleId: s.moduleId } : { legacy: false }) }, include: { module: true }, orderBy: { order: "asc" } });
  return s.topicIds?.length ? all.filter((t) => s.topicIds!.includes(t.id) || (t.parentId && s.topicIds!.includes(t.parentId))) : all;
}
async function material(u: AuthUser, s: Scope) {
  const topics = await topicsIn(s);
  const pages = await db.documentPage.findMany({
    where: { version: { currentOf: { is: { subjectId: s.subjectId, category: { notIn: ["PYQ", "ASSIGNMENT", "TUTORIAL", "HANDOUT"] }, ...canSee(u), ...(s.resourceId ? { id: s.resourceId } : {}) } } }, ...(s.pages?.length ? { number: { in: s.pages } } : {}), ...(s.resourceId ? {} : { topicMappings: { some: { topicId: { in: topics.map((t) => t.id) }, kind: "STRONG" } } }) },
    include: { blocks: { orderBy: { order: "asc" } }, topicMappings: { where: { kind: "STRONG" } }, version: { include: { resource: true } } }, orderBy: [{ versionId: "asc" }, { number: "asc" }] });
  return { topics, pages };
}
type Cite = { label: string; resourceId: string; page: number; questionId?: string };
const clean = (b: { kind: string; text: string; correctedText: string | null }) => (b.kind !== "image" && !/SYNTHETIC TEST FIXTURE/i.test(b.text) ? (b.correctedText ?? b.text).trim() : "");

export const NOTE_KINDS: Record<string, string> = { complete: "Complete notes", short: "Short notes", formulas: "Formula sheet", definitions: "Important definitions", questions: "Frequently asked questions", lastminute: "Last-minute revision sheet" };
export async function makeNotes(u: AuthUser, s: Scope, kind: string) {
  const { topics, pages } = await material(u, s), subject = await db.subject.findUniqueOrThrow({ where: { id: s.subjectId } });
  const an = await subjectAnalytics(s.subjectId, {} as Filters), stat = new Map(an.topics.map((t) => [t.topicId, t]));
  const cites: Cite[] = [], cite = (c: Cite) => { let i = cites.findIndex((x) => x.label === c.label); if (i < 0) i = cites.push(c) - 1; return `[${i + 1}]`; };
  const md: string[] = [`# ${subject.code} ${subject.name}: ${NOTE_KINDS[kind]}`, "_Compiled automatically from your uploaded material. Numbers in brackets refer to the source list at the end._"];
  const seen = new Set<string>(); let module = "", body = 0;
  const list = kind === "lastminute" || kind === "questions" ? [...topics].sort((a, b) => (stat.get(b.id)?.score ?? 0) - (stat.get(a.id)?.score ?? 0)).filter((t) => (stat.get(t.id)?.papers ?? 0) > 0).slice(0, 12) : topics;
  const groups = s.resourceId ? pages.map((p) => ({ title: p.title ?? `Page ${p.number}`, module: "", pages: [p], stat: undefined as any, id: "" })) : list.map((t) => ({ title: t.name, module: t.module ? `Module ${t.module.number}: ${t.module.title}` : "Other topics", pages: pages.filter((p) => p.topicMappings.some((m) => m.topicId === t.id)), stat: stat.get(t.id), id: t.id }));
  for (const g of groups) {
    const out: string[] = [];
    for (const p of g.pages) {
      const c = cite({ label: pageLabel(p.version.resource, p.version.fileType, p.number), resourceId: p.version.resourceId, page: p.number });
      const bl = p.blocks.filter((b) => clean(b) && !["title", "heading"].includes(b.kind) && !seen.has(b.id));
      const take = kind === "formulas" ? bl.filter((b) => b.kind === "formula") : kind === "definitions" ? bl.filter((b) => DEF.test(clean(b))) : kind === "short" ? bl.slice(0, 3) : kind === "lastminute" ? bl.filter((b) => b.kind === "formula" || DEF.test(clean(b))).slice(0, 3) : kind === "questions" ? [] : bl;
      for (const b of take) { seen.add(b.id); out.push(b.kind === "formula" ? `- \`${clean(b)}\` ${c}` : `${"  ".repeat(b.level)}- ${clean(b)} ${c}`); }
    }
    if (["complete", "questions", "lastminute"].includes(kind) && g.id) {
      const qs = await db.question.findMany({ where: { source: "EXAM", resource: { visibility: "PUBLIC" }, reviewStatus: { not: "REJECTED" }, examination: { duplicateOfId: null }, topics: { some: { topicId: g.id } } }, include: { examination: true, resource: true }, take: kind === "lastminute" ? 2 : 6 });
      if (qs.length) out.push(...(out.length ? ["", "**Asked in exams**"] : []), ...qs.map((q) => `- ${q.text}${q.marks ? ` (${q.marks} marks)` : ""} ${cite({ label: questionLabel(q), resourceId: q.resourceId, page: q.page, questionId: q.id })}`));
    }
    if (!out.length) continue;
    if (g.module !== module && g.module && !["lastminute", "questions"].includes(kind)) md.push(`## ${(module = g.module)}`);
    md.push(`### ${g.title}${g.stat?.papers ? ` (priority ${g.stat.score}/100, ${g.stat.papers} of ${g.stat.eligiblePapers} papers)` : ""}`, ...out); body++;
  }
  if (!body) throw bad("No matching material was found for this selection. Upload lectures for it or choose a wider scope.");
  md.push("## Sources", ...cites.map((c, i) => `${i + 1}. ${c.label}`));
  return { title: `${subject.code} ${NOTE_KINDS[kind]}`, content: md.join("\n"), citations: cites };
}

const DEF = /^(.{3,60}?)\s+(is|are|means|refers to|groups|divides|overlaps|lets|prevents?)\s+(.{15,})$/i;
/** A term worth a card: a short noun phrase, not the opening of a sentence, a step of an example or a line of code. */
export function isTerm(t: string) {
  const w = t.trim().split(/\s+/);
  return w.length <= 6 && /^[A-Za-z]/.test(t) && t.length >= 3 && !/[{};="%\[\]<>?→⇒]|->|\(\s*$|,|:/.test(t) && !/^\W*(it|this|that|they|these|those|there|the following|two|three|if|when|whenever|while|for|so|therefore|thus|hence|then|another|other|one|step|example|some|each|every|all|both|we|you|our|your|what|how|why|here|now|in|on|at|by|to|from|with|because|since|after|before|as|only|not|most|many|given|suppose|assume|consider|note|solution|answer|result|output|input|int|float|char|else|user \d|time)\b/i.test(t)
    && !/\b(that|which|who|to|and|or|of|the|a|an|by|for|in|on|with|at|is|are|can|may|must|will|has|have)$/i.test(t) && !/\b(is|are|can|may|must|will|has|have|which|that|who)\b/i.test(t) && !/\b[PRTQS](\d+|[ijn])\b|\d{2,}/.test(t) && !/^the (process|operating system|user|system|program|page|head|kernel)(es|s)?$/i.test(t);
}
/** Front of a revision card for one line of a lecture, or null when the line is not a definition or a general formula. */
export function cardFront(kind: string, t: string): string | null {
  const f = t.match(/^([^=]{3,45}?)\s*=\s*(.+)$/);
  if (f) return kind === "formula" && isTerm(f[1]) && /[+\-–×x*/÷()]/.test(f[2]) && (f[2].match(/[A-Za-z]{3,}/g) ?? []).length >= 2 && !/[{};"%]|\d\s*[+\-–*×/]\s*\d/.test(f[2]) ? `Formula: ${f[1].trim()}` : null;
  if (kind === "formula" || kind === "code") return null;
  const named = t.match(/^([^:–—]{3,45}?)\s*(?::|\s[–—-])\s+(.{25,})$/), said = t.match(/^(.{3,60}?)\s+(is|are|means|refers to)\s+(?!not\b|also\b|then\b|now\b|used\b|said\b|\w+ed by\b)(.{20,})$/i);
  if (named && isTerm(named[1]) && named[2].split(/\s+/).length >= 5) return `What is meant by: ${named[1].trim()}?`;
  const term = said?.[1].replace(/^(a|an|the)\s+/i, "").trim(); return said && isTerm(said[1]) && term && isTerm(term) ? `What is meant by: ${term[0].toUpperCase()}${term.slice(1)}?` : null;
}
const CARDS = 60;
export async function makeCards(u: AuthUser, s: Scope) {
  const { pages } = await material(u, s), score = new Map((await subjectAnalytics(s.subjectId, {} as Filters)).topics.map((t) => [t.topicId, t.score])), had = new Set((await db.flashcard.findMany({ where: { userId: u.id, subjectId: s.subjectId }, select: { front: true } })).map((c) => c.front.toLowerCase())), rows: Prisma.FlashcardCreateManyInput[] = [];
  for (const p of pages) {
    const citation = { label: pageLabel(p.version.resource, p.version.fileType, p.number), resourceId: p.version.resourceId, page: p.number }, topicId = [...p.topicMappings].sort((a, b) => (score.get(b.topicId) ?? 0) - (score.get(a.topicId) ?? 0))[0]?.topicId;
    for (const b of p.blocks) {
      const t = clean(b); if (!t || ["title", "heading"].includes(b.kind)) continue;
      const front = cardFront(b.kind, t);
      if (front && !rows.some((r) => r.front.toLowerCase() === front.toLowerCase())) rows.push({ userId: u.id, subjectId: s.subjectId, topicId, front, back: t, citation, origin: "EXTRACTED" });
    }
  }
  // Most asked topics first and not more than one sitting at a time; asking again brings the next ones.
  const found = rows.length, fresh = rows.filter((r) => !had.has(r.front.toLowerCase())).sort((a, b) => (score.get(b.topicId ?? "") ?? 0) - (score.get(a.topicId ?? "") ?? 0)).slice(0, CARDS); rows.splice(0, rows.length, ...fresh);
  const { count } = rows.length ? await db.flashcard.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
  return { found, added: count };
}

/** SM-2 spaced repetition. quality: 0 again, 3 hard, 4 good, 5 easy */
export function sm2(c: { ease: number; intervalDays: number; repetitions: number }, quality: number) {
  if (quality < 3) return { ease: Math.max(1.3, c.ease - .2), intervalDays: 0, repetitions: 0 };
  const ease = Math.max(1.3, c.ease + .1 - (5 - quality) * (.08 + (5 - quality) * .02)), repetitions = c.repetitions + 1;
  return { ease, repetitions, intervalDays: repetitions === 1 ? 1 : repetitions === 2 ? (quality === 3 ? 3 : 6) : Math.max(c.intervalDays + 1, Math.round(c.intervalDays * ease)) };
}

export const MOCK_MODES: Record<string, string> = { historical: "Exact past paper", random: "Mixed past questions", numerical: "New numericals", repeated: "Repeated questions", weak: "Weak topics", module: "Module test" };
type MQ = { label: string; text: string; marks: number; choiceGroup?: string | null; origin: string; sourceQuestionId?: string; answer?: string; solution?: string; topicIds: string[] };
export async function makeMock(u: AuthUser, i: { subjectId: string; mode: string; examinationId?: string; moduleId?: string; totalMarks?: number; examType?: string; seed: number }) {
  const b = await loadBank(i.subjectId), r = rng(i.seed);
  const full = new Map((await db.question.findMany({ where: { id: { in: b.questions.map((q) => q.id) } }, include: { examination: true, resource: true } })).map((q) => [q.id, q]));
  const conv = (q: (typeof b.questions)[number], label: string): MQ => { const f = full.get(q.id)!, s = solve(f.text); return { label, text: (f.context ? f.context + " " : "") + f.text, marks: f.marks!, origin: "PYQ", sourceQuestionId: q.id, answer: s?.answer, solution: s?.steps.join("\n"), topicIds: q.topics.map((t) => t.topicId) }; };
  if (i.mode === "historical") {
    const e = b.allExams.find((x) => x.id === i.examinationId); if (!e) throw bad("Choose a past paper");
    if (!e.maxMarks || !e.durationMinutes) throw bad("This paper has no printed duration or maximum marks, so it cannot be timed. A reviewer can add them.");
    return { title: `${examName(e)} (past paper)`, duration: e.durationMinutes, total: e.maxMarks, choiceRules: e.choiceRules, questions: b.questions.filter((q) => q.examinationId === e.id).map((q) => ({ ...conv(q, full.get(q.id)!.label), marks: full.get(q.id)!.marks ?? 0, choiceGroup: q.choiceGroup ? `${q.choiceGroup}|${q.choiceOption}` : null })) };
  }
  // Size and timing follow the median of real papers of the requested type.
  const like = chronological(b.exams.filter((e) => !i.examType || e.examType === i.examType)), src = like.length ? like : b.exams;
  const total = i.totalMarks ?? median(src.map((e) => e.maxMarks).filter((m): m is number => !!m)) ?? 50;
  const perMark = median(b.allExams.filter((e) => e.durationMinutes && e.maxMarks).map((e) => e.durationMinutes! / e.maxMarks!)) ?? 3;
  // Text of a barely readable scan stays out until a reviewer has checked it.
  const readable = (id: string) => { const f = full.get(id); return !!f && (f.confidence >= .85 || f.reviewStatus === "APPROVED"); };
  const usable = b.questions.filter((q) => q.marks && readable(q.id)), out: MQ[] = []; let sum = 0;
  if (i.mode === "numerical") {
    const asked = new Set((await db.topic.findMany({ where: { subjectId: i.subjectId, legacy: false, ...(i.moduleId ? { moduleId: i.moduleId } : {}) }, select: { key: true, id: true } })).map((t) => t.key));
    const ids = new Map((await db.topic.findMany({ where: { subjectId: i.subjectId }, select: { key: true, id: true } })).map((t) => [t.key, t.id]));
    const ss = SOLVERS.filter((s) => s.topicKeys.some((k) => asked.has(k))); if (!ss.length) throw bad("There are no verified numerical templates for this selection yet");
    const avoid = new Set([...full.values()].map((q) => q.text));
    for (let n = 0; sum < Math.min(total, 60) && n < 24; n++) { const s = ss[n % ss.length], v = variant(s, r, avoid); if (!v) continue; const marks = Math.min(5, total - sum); out.push({ label: `Q${out.length + 1}`, text: v.text, marks, origin: "GENERATED", answer: v.answer, solution: v.steps.join("\n"), topicIds: s.topicKeys.map((k) => ids.get(k)).filter((x): x is string => !!x) }); sum += marks; }
  } else {
    let pool = usable;
    if (i.mode === "module") pool = usable.filter((q) => q.topics.some((t) => b.rawTopics.find((x) => x.id === t.topicId)?.moduleId === i.moduleId));
    if (i.mode === "repeated") { const papers = new Map<string, Set<string>>(); for (const q of usable) if (q.clusterId) papers.set(q.clusterId, (papers.get(q.clusterId) ?? new Set()).add(q.examinationId)); pool = usable.filter((q) => q.clusterId && papers.get(q.clusterId)!.size >= 2); }
    if (i.mode === "weak") { const weak = new Set((await db.studentProgress.findMany({ where: { userId: u.id, state: { in: ["LEARNING", "REVISION_REQUIRED"] }, topic: { subjectId: i.subjectId } } })).map((p) => p.topicId)); pool = usable.filter((q) => q.topics.some((t) => weak.has(t.topicId))); if (!pool.length) throw bad("Mark some topics as Learning or Revision required first, so weak topics are known"); }
    if (!pool.length) throw bad("No past questions match this selection");
    pool = pool.map((q) => ({ q, k: r() })).sort((a, z) => a.k - z.k).map((x) => x.q);
    const usedC = new Set<string>(), usedT = new Map<string, number>();
    for (const strict of [true, false]) for (const q of pool) { // first pass spreads topics, second fills up
      if (sum + q.marks! > total || out.some((o) => o.sourceQuestionId === q.id) || (q.clusterId && usedC.has(q.clusterId))) continue;
      const t = q.topics[0]?.topicId ?? ""; if (strict && usedT.has(t)) continue;
      out.push(conv(q, `Q${out.length + 1}`)); sum += q.marks!; usedT.set(t, 1); if (q.clusterId) usedC.add(q.clusterId);
    }
  }
  return { title: `${MOCK_MODES[i.mode]}${i.examType ? ` (${i.examType} length)` : ""}`, duration: Math.max(10, Math.round((sum * perMark) / 5) * 5), total: sum, choiceRules: {}, questions: out };
}

/** Statements the answer to a question should contain, taken from its best lecture pages. */
export async function answerPoints(u: AuthUser, questionId: string | null, topicIds: string[]) {
  const maps = questionId ? await db.questionPageMapping.findMany({ where: { questionId, kind: { in: ["DIRECT", "STRONG"] }, status: { not: "REJECTED" }, page: { version: { currentOf: { is: canSee(u) } } } }, orderBy: { score: "desc" }, take: 2 }) : [];
  const ids = maps.length ? maps.map((m) => m.pageId) : (await db.pageTopicMapping.findMany({ where: { topicId: { in: topicIds }, kind: "STRONG", page: { version: { currentOf: { is: canSee(u) } } } }, orderBy: { score: "desc" }, take: 2 })).map((m) => m.pageId);
  const pages = await db.documentPage.findMany({ where: { id: { in: ids } }, include: { blocks: { orderBy: { order: "asc" } }, version: { include: { resource: true } } } });
  return pages.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).flatMap((p) => p.blocks.filter((b) => !["title", "heading"].includes(b.kind) && clean(b).split(" ").length >= 4).map((b) => ({ text: clean(b), source: { label: pageLabel(p.version.resource, p.version.fileType, p.number), resourceId: p.version.resourceId, page: p.number } }))).slice(0, 8);
}
export async function grade(u: AuthUser, q: { text: string; marks: number; answer?: string | null; sourceQuestionId?: string | null; topicIds: string[] }, answer: string) {
  const solved = q.answer ? { answer: q.answer } : solve(q.text), points = await answerPoints(u, q.sourceQuestionId ?? null, q.topicIds);
  const e = await ai.evaluate({ question: q.text, answer, maxMarks: q.marks, points, expected: solved?.answer ?? null });
  return { ...e, model: solved ? solve(q.text)?.steps ?? [] : points.map((p) => p.text), sources: [...new Map(points.map((p) => [p.source.label, p.source])).values()], label: "Automatic estimate. This is not an official university evaluation." };
}
