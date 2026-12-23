/** Deterministic exam statistics. Pure functions, no database and no AI, so every number can be unit-tested. */
import { tierOf, type ImportanceWeights, type Tier } from "@muj/shared";

export interface SExam { id: string; label: string; examType: string | null; academicYear: string | null; examDate: string | null; maxMarks: number | null; choiceRules: Record<string, { pick: number }> }
export interface SQuestion {
  id: string; examinationId: string; marks: number | null; isNumerical: boolean; type: string; bloom: string | null; choiceGroup: string | null; choiceOption: string | null;
  clusterId: string | null; topics: { topicId: string; weight: number }[];
}
export interface STopic { id: string; name: string; parentId: string | null; moduleId: string | null; legacy: boolean; dependants: number; courseworkQuestions: number; minutes: number }

const TYPE_ORDER: Record<string, number> = { MTE: 1, ETE: 2, MAKEUP: 3, SUMMER: 4 };
export const startYear = (y: string | null) => (y ? Number(y.slice(0, 4)) : null);
const when = (e: SExam) => e.examDate ?? `${startYear(e.academicYear) ?? 0}-${String((TYPE_ORDER[e.examType ?? ""] ?? 0) + 8).padStart(2, "0")}`;
export const chronological = (exams: SExam[]) => [...exams].sort((a, b) => when(a).localeCompare(when(b)));
export const median = (x: number[]) => { if (!x.length) return null; const s = [...x].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const mean = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : null);
const count = (x: (string | null)[]) => x.reduce<Record<string, number>>((m, k) => { const key = k ?? "Unknown"; m[key] = (m[key] ?? 0) + 1; return m; }, {});

/** A topic plus everything below it. */
export function descendants(topics: { id: string; parentId: string | null }[]) {
  const kids = new Map<string, string[]>();
  for (const t of topics) if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t.id]);
  const all = (id: string, seen = new Set<string>()): Set<string> => { if (!seen.has(id)) { seen.add(id); for (const k of kids.get(id) ?? []) all(k, seen); } return seen; };
  return new Map(topics.map((t) => [t.id, all(t.id)]));
}

/** Marks a student can actually obtain when internal choices are respected.
 *  `value` lets the same logic compute covered marks: the student picks the best options for them. */
export function bestMarks(exam: SExam, qs: SQuestion[], value: (q: SQuestion) => number = (q) => q.marks ?? 0) {
  let compulsory = 0;
  const groups = new Map<string, Map<string, number>>();
  for (const q of qs) {
    if (!q.choiceGroup) { compulsory += value(q); continue; }
    const g = groups.get(q.choiceGroup) ?? new Map<string, number>();
    g.set(q.choiceOption ?? q.id, (g.get(q.choiceOption ?? q.id) ?? 0) + value(q));
    groups.set(q.choiceGroup, g);
  }
  let optional = 0;
  for (const [g, opts] of groups) optional += [...opts.values()].sort((a, b) => b - a).slice(0, exam.choiceRules[g]?.pick ?? 1).reduce((a, b) => a + b, 0);
  return { compulsory, optional, total: compulsory + optional };
}

export interface TopicStat {
  topicId: string; name: string; moduleId: string | null; parentId: string | null; legacy: boolean; foundational: boolean; minutes: number;
  occurrences: number; papers: number; eligiblePapers: number; frequencyPct: number; years: string[];
  exposureMarks: number; totalMarks: number; avgMarksPerOccurrence: number | null; avgMarksPerPaper: number; maxMarks: number | null; minMarks: number | null; medianMarks: number | null;
  compulsoryMarks: number; optionalMarks: number; questionsWithoutMarks: number;
  lastAppeared: string | null; yearsSinceLast: number | null; recentRun: number; longestRun: number;
  byExamType: Record<string, number>; numerical: number; theory: number; byType: Record<string, number>; byBloom: Record<string, number>; repeatedPatterns: number;
  trend: "RISING" | "STEADY" | "FALLING" | "INSUFFICIENT_DATA"; courseworkQuestions: number;
  score: number; tier: Tier; components: { key: keyof ImportanceWeights; label: string; value: number | null; weight: number; effectiveWeight: number }[]; reasons: string[]; questionIds: string[];
}

const COMPONENT_LABEL: Record<keyof ImportanceWeights, string> = {
  frequency: "Historical paper frequency", marks: "Normalised marks contribution", recency: "Recent paper frequency", pattern: "Repeated question patterns", syllabus: "In current syllabus", coursework: "Assignment and tutorial overlap",
};

export function topicStats(exams: SExam[], questions: SQuestion[], topics: STopic[], weights: ImportanceWeights, ctx: { hasSyllabus: boolean; hasCoursework: boolean }): TopicStat[] {
  const order = chronological(exams), n = order.length;
  const byId = new Map(order.map((e) => [e.id, e]));
  const qs = questions.filter((q) => byId.has(q.examinationId));
  const clusterPapers = new Map<string, Set<string>>();
  for (const q of qs) if (q.clusterId) (clusterPapers.get(q.clusterId) ?? clusterPapers.set(q.clusterId, new Set()).get(q.clusterId)!).add(q.examinationId);
  const tree = descendants(topics);
  const latestYear = Math.max(0, ...order.map((e) => startYear(e.academicYear) ?? 0));

  const base = topics.map((t) => {
    const ids = tree.get(t.id)!;
    // a question counted once even when it maps to several subtopics of the same parent
    const mine = qs.map((q) => ({ q, w: q.topics.filter((x) => ids.has(x.topicId)).reduce((a, x) => a + x.weight, 0) })).filter((x) => x.w > 0);
    const papers = new Set(mine.map((x) => x.q.examinationId));
    const marks = mine.map((x) => x.q.marks).filter((m): m is number => m !== null);
    const attributed = mine.reduce((a, x) => a + (x.q.marks ?? 0) * Math.min(1, x.w), 0);
    const flags = order.map((e) => papers.has(e.id));
    let recentRun = 0; for (let i = n - 1; i >= 0 && flags[i]; i--) recentRun++;
    let longestRun = 0, run = 0; for (const f of flags) { run = f ? run + 1 : 0; longestRun = Math.max(longestRun, run); }
    const last = flags.lastIndexOf(true);
    const lastY = last >= 0 ? startYear(order[last].academicYear) : null;
    const recent = order.slice(-3);
    const half = n >> 1, rate = (a: number, b: number) => flags.slice(a, b).filter(Boolean).length / Math.max(1, b - a);
    const diff = n >= 4 ? rate(n - half, n) - rate(0, n - half) : 0;
    const patterns = new Set(mine.map((x) => x.q.clusterId).filter((c): c is string => !!c && clusterPapers.get(c)!.size >= 2));
    const strongest = Math.max(0, ...[...patterns].map((c) => clusterPapers.get(c)!.size));
    return { t, mine, papers, marks, attributed, recentRun, longestRun, last, lastY, diff, patterns, strongest, recentRate: recent.filter((e) => papers.has(e.id)).length / Math.max(1, recent.length), recentN: recent.length };
  });
  // Normalise marks against the heaviest leaf-level topic so broad parents do not flatten everything else.
  const parentIds = new Set(topics.map((t) => t.parentId).filter(Boolean));
  const top = Math.max(1e-9, ...base.filter((b) => !parentIds.has(b.t.id)).map((b) => b.attributed / Math.max(1, n)));

  return base.map((b) => {
    const { t, mine, papers } = b;
    const coursework = [...tree.get(t.id)!].reduce((a, id) => a + (topics.find((x) => x.id === id)?.courseworkQuestions ?? 0), 0);
    const value: Record<keyof ImportanceWeights, number | null> = {
      frequency: n ? (100 * papers.size) / n : null,
      marks: n && b.mine.some((x) => x.q.marks !== null) ? Math.min(100, (100 * (b.attributed / n)) / top) : n && !mine.length ? 0 : null,
      recency: n ? 100 * b.recentRate : null,
      pattern: n >= 2 ? Math.min(100, (100 * b.strongest) / n) : null,
      syllabus: ctx.hasSyllabus ? (t.legacy ? 0 : 100) : null,
      coursework: ctx.hasCoursework ? Math.min(100, (100 * coursework) / 2) : null,
    };
    const keys = Object.keys(value) as (keyof ImportanceWeights)[];
    const avail = keys.filter((k) => value[k] !== null && weights[k] > 0), sum = avail.reduce((a, k) => a + weights[k], 0);
    const score = sum ? Math.round(avail.reduce((a, k) => a + weights[k] * value[k]!, 0) / sum) : 0;
    const numerical = mine.filter((x) => x.q.isNumerical).length;
    const optional = mine.filter((x) => x.q.choiceGroup).reduce((a, x) => a + (x.q.marks ?? 0), 0);
    const avgOcc = mean(b.marks);
    const reasons: string[] = [];
    if (n) reasons.push(`Present in ${papers.size} of ${n} eligible paper${n === 1 ? "" : "s"}.`);
    if (avgOcc !== null) reasons.push(`Historical average of ${round(avgOcc)} marks per question.`);
    if (b.recentRun >= 2) reasons.push(`Appeared in each of the last ${b.recentRun} examinations.`);
    else if (papers.size) reasons.push(`Last appeared in ${order[b.last].label}.`);
    if (b.patterns.size) reasons.push(`${b.patterns.size} question pattern${b.patterns.size > 1 ? "s" : ""} repeated across papers.`);
    if (coursework) reasons.push(`${coursework} assignment or tutorial question${coursework > 1 ? "s" : ""} on this topic.`);
    if (ctx.hasSyllabus) reasons.push(t.legacy ? "Not in the current course handout." : "Present in the current syllabus.");
    const missing = keys.filter((k) => value[k] === null && weights[k] > 0);
    if (missing.length) reasons.push(`No data for: ${missing.map((k) => COMPONENT_LABEL[k].toLowerCase()).join(", ")}. The other weights were rescaled.`);
    if (n && n < 3) reasons.push(`Based on only ${n} paper${n === 1 ? "" : "s"}, so treat this score with caution.`);
    return {
      topicId: t.id, name: t.name, moduleId: t.moduleId, parentId: t.parentId, legacy: t.legacy, foundational: !papers.size && t.dependants > 0, minutes: t.minutes,
      occurrences: mine.length, papers: papers.size, eligiblePapers: n, frequencyPct: n ? round((100 * papers.size) / n) : 0,
      years: [...new Set(order.filter((e) => papers.has(e.id)).map((e) => e.academicYear).filter((y): y is string => !!y))],
      exposureMarks: round(b.marks.reduce((a, m) => a + m, 0)), totalMarks: round(b.attributed), avgMarksPerOccurrence: avgOcc === null ? null : round(avgOcc), avgMarksPerPaper: n ? round(b.attributed / n, 2) : 0,
      maxMarks: b.marks.length ? Math.max(...b.marks) : null, minMarks: b.marks.length ? Math.min(...b.marks) : null, medianMarks: median(b.marks),
      compulsoryMarks: round(b.marks.reduce((a, m) => a + m, 0) - optional), optionalMarks: round(optional), questionsWithoutMarks: mine.length - b.marks.length,
      lastAppeared: b.last >= 0 ? order[b.last].label : null, yearsSinceLast: b.lastY !== null && latestYear ? latestYear - b.lastY : null, recentRun: b.recentRun, longestRun: b.longestRun,
      byExamType: count([...papers].map((id) => byId.get(id)!.examType)), numerical, theory: mine.length - numerical, byType: count(mine.map((x) => x.q.type)), byBloom: count(mine.map((x) => x.q.bloom)),
      repeatedPatterns: b.patterns.size, trend: n < 4 ? "INSUFFICIENT_DATA" : b.diff >= .25 ? "RISING" : b.diff <= -.25 ? "FALLING" : "STEADY", courseworkQuestions: coursework,
      score, tier: tierOf(score, papers.size), reasons, questionIds: mine.map((x) => x.q.id),
      components: keys.map((k) => ({ key: k, label: COMPONENT_LABEL[k], value: value[k] === null ? null : round(value[k]!), weight: weights[k], effectiveWeight: sum && value[k] !== null ? round((100 * weights[k]) / sum) : 0 })),
    } satisfies TopicStat;
  }).sort((a, b) => b.score - a.score || b.totalMarks - a.totalMarks || a.name.localeCompare(b.name));
}

export interface PaperCoverage { examId: string; label: string; academicYear: string | null; obtainable: number; covered: number; pct: number; compulsory: { covered: number; total: number }; optional: { covered: number; total: number }; missingMarks: number }

/** Historical marks coverage: syllabus exposure on past papers, never a predicted score. */
export function coverage(exams: SExam[], questions: SQuestion[], completed: Set<string>) {
  const papers: PaperCoverage[] = [];
  for (const e of chronological(exams)) {
    const qs = questions.filter((q) => q.examinationId === e.id), all = bestMarks(e, qs);
    if (!all.total) continue;
    const share = (q: SQuestion) => (q.marks ?? 0) * Math.min(1, q.topics.filter((t) => completed.has(t.topicId)).reduce((a, t) => a + t.weight, 0));
    const c = bestMarks(e, qs, share);
    papers.push({ examId: e.id, label: e.label, academicYear: e.academicYear, obtainable: round(all.total), covered: round(c.total), pct: round((100 * c.total) / all.total),
      compulsory: { covered: round(c.compulsory), total: round(all.compulsory) }, optional: { covered: round(c.optional), total: round(all.optional) }, missingMarks: qs.filter((q) => q.marks === null).length });
  }
  const p = papers.map((x) => x.pct);
  return { papers, average: p.length ? round(mean(p)!) : null, median: median(p), min: p.length ? Math.min(...p) : null, max: p.length ? Math.max(...p) : null };
}

/** Which single topic adds the most average coverage per study minute? */
export function nextBest(exams: SExam[], questions: SQuestion[], topics: STopic[], completed: Set<string>, limit = 5) {
  const now = coverage(exams, questions, completed).average ?? 0, asked = new Set(questions.flatMap((q) => q.topics.map((t) => t.topicId)));
  return topics.filter((t) => asked.has(t.id) && !completed.has(t.id)).map((t) => {
    const after = coverage(exams, questions, new Set([...completed, t.id])).average ?? 0;
    return { topicId: t.id, name: t.name, minutes: t.minutes, from: now, to: after, gain: round(after - now, 2), gainPerHour: round(((after - now) / t.minutes) * 60, 2) };
  }).filter((x) => x.gain > 0).sort((a, b) => b.gainPerHour - a.gainPerHour).slice(0, limit);
}
