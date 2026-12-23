import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS, tierOf } from "@muj/shared";
import { bestMarks, coverage, nextBest, topicStats, type SExam, type SQuestion, type STopic } from "../src/services/stats.ts";
import { plan, type PTopic } from "../src/services/planner.ts";
import { sm2 } from "../src/services/generate.ts";

const E = (id: string, y: string, t = "ETE", rules = {}): SExam => ({ id, label: `${t} ${y}`, examType: t, academicYear: y, examDate: null, maxMarks: 20, choiceRules: rules });
const Q = (id: string, e: string, marks: number | null, topics: string[], x: Partial<SQuestion> = {}): SQuestion => ({ id, examinationId: e, marks, isNumerical: false, type: "Theory", bloom: null, choiceGroup: null, choiceOption: null, clusterId: null, topics: topics.map((topicId) => ({ topicId, weight: 1 / topics.length })), ...x });
const T = (id: string, x: Partial<STopic> = {}): STopic => ({ id, name: id, parentId: null, moduleId: "m", legacy: false, dependants: 0, courseworkQuestions: 0, minutes: 30, ...x });
const exams = [E("a", "2022-23"), E("b", "2023-24"), E("c", "2024-25")], ctx = { hasSyllabus: true, hasCoursework: false };
describe("topic statistics", () => {
  const qs = [Q("1", "a", 5, ["p"], { clusterId: "k" }), Q("2", "b", 10, ["p"], { clusterId: "k" }), Q("3", "b", 4, ["p"]), Q("4", "c", 6, ["p", "s"]), Q("5", "a", null, ["s"])];
  const [st, get] = [topicStats(exams, qs, [T("p"), T("s"), T("x", { dependants: 2 })], DEFAULT_WEIGHTS, ctx), (id: string) => st.find((t) => t.topicId === id)!];
  it("counts papers, not questions", () => { expect(get("p")).toMatchObject({ papers: 3, occurrences: 4, eligiblePapers: 3, frequencyPct: 100, recentRun: 3 }); });
  it("splits marks of multi-topic questions", () => { expect(get("p").totalMarks).toBe(22); expect(get("p").exposureMarks).toBe(25); expect(get("s").totalMarks).toBe(3); });
  it("reports missing marks instead of assuming zero", () => { expect(get("s")).toMatchObject({ questionsWithoutMarks: 1, avgMarksPerOccurrence: 6 }); });
  it("counts a pattern as repeated only across papers", () => { expect(get("p").repeatedPatterns).toBe(1); });
  it("does not give an unasked topic a priority", () => { expect(get("x")).toMatchObject({ papers: 0, tier: "NOT_ASKED", foundational: true }); });
  it("rescales when a component has no data", () => { const c = get("p").components; expect(c.find((x) => x.key === "coursework")).toMatchObject({ value: null, effectiveWeight: 0 }); expect(c.reduce((a, x) => a + x.effectiveWeight, 0)).toBeCloseTo(100, 0); });
  it("refuses a trend on few papers", () => { expect(get("p").trend).toBe("INSUFFICIENT_DATA"); });
  it("counts a question once for a parent of two mapped subtopics", () => { const r = topicStats([exams[0]], [Q("1", "a", 8, ["c1", "c2"])], [T("par"), T("c1", { parentId: "par" }), T("c2", { parentId: "par" })], DEFAULT_WEIGHTS, ctx); expect(r.find((t) => t.topicId === "par")).toMatchObject({ occurrences: 1, totalMarks: 8 }); });
  it("tier boundaries", () => { expect([85, 84, 70, 55, 40, 39].map((s) => tierOf(s, 1))).toEqual(["CRITICAL", "VERY_HIGH", "VERY_HIGH", "HIGH", "MODERATE", "LOWER"]); });
});
describe("coverage with internal choice", () => {
  const e = E("a", "2023-24", "ETE", { g: { pick: 1 } }), qs = [Q("1", "a", 10, ["p"]), Q("2", "a", 10, ["p"], { choiceGroup: "g", choiceOption: "A" }), Q("3", "a", 10, ["s"], { choiceGroup: "g", choiceOption: "B" })];
  it("does not count both options", () => { expect(bestMarks(e, qs).total).toBe(20); });
  it("lets the student pick the option they know", () => { expect(coverage([e], qs, new Set(["s"])).average).toBe(50); expect(coverage([e], qs, new Set(["p"])).average).toBe(100); });
  it("is empty, not zero, without papers", () => { expect(coverage([], [], new Set()).average).toBeNull(); });
  it("ranks the next topic by gain per hour", () => { expect(nextBest([e], qs, [T("p"), T("s", { minutes: 10 })], new Set())[0].topicId).toBe("s"); });
});
describe("planner", () => {
  const P = (id: string, value: number, x: Partial<PTopic> = {}): PTopic => ({ id, name: id, moduleNumber: 1, minutes: 30, value, score: value * 10, prerequisites: [], weak: false, numericalShare: 0, links: [], practice: [], ...x });
  const base = { level: "some" as const, preference: "balanced" as const, completed: [], breaks: true };
  it("never exceeds the time and learns prerequisites first", () => { for (const minutes of [30, 60, 120, 240, 600]) { const r = plan([P("a", 5, { prerequisites: ["b"] }), P("b", 0), P("c", 9), P("d", 3)], { ...base, minutes }); expect(r.studyMinutes).toBeLessThanOrEqual(minutes); const o = r.tasks.filter((t) => t.kind === "LEARN").map((t) => t.topicId); if (o.includes("a")) expect(o.indexOf("b")).toBeLessThan(o.indexOf("a")); } });
  it("skips completed topics", () => { expect(plan([P("a", 5), P("b", 4)], { ...base, minutes: 60, completed: ["a"] }).chosen).toEqual(["b"]); });
});
it("SM-2 grows after success and resets after failure", () => { let c = { ease: 2.5, intervalDays: 0, repetitions: 0 }; const d: number[] = []; for (let i = 0; i < 4; i++) { c = sm2(c, 4); d.push(c.intervalDays); } expect(d).toEqual([1, 6, 15, 38]); expect(sm2(c, 0)).toMatchObject({ intervalDays: 0, repetitions: 0 }); });
