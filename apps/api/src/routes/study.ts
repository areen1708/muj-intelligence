import { z } from "zod";
import { ExamType, TopicState } from "@muj/database";
import { COMPLETED_STATES } from "@muj/shared";
import { studied, streak } from "../lib/activity.ts";
import { ai } from "../lib/ai.ts";
import { canSee, type AuthUser } from "../lib/auth.ts";
import { db } from "../lib/db.ts";
import { bad, HttpError, notFound } from "../lib/errors.ts";
import { route } from "../lib/router.ts";
import { completedTopics, coverageFor, expandCompleted, filterSchema, loadBank, subjectAnalytics, type Filters } from "../services/analytics.ts";
import { grade, makeCards, makeMock, makeNotes, MOCK_MODES, NOTE_KINDS, sm2 } from "../services/generate.ts";
import { plan, type PInput, type PTopic } from "../services/planner.ts";
import { solve } from "../services/solvers.ts";
import { pageLabel, questionLabel } from "../services/tutor.ts";
import { sniff } from "../services/uploads.ts";
import { staleTopics } from "./academics.ts";
import { fileName, files } from "./documents.ts";
import { question } from "./questions.ts";

const T = "Study";
const subject = async (id: string) => { const s = await db.subject.findUnique({ where: { id } }); if (!s) throw notFound("Subject"); return s; };
const attach = (res: any, name: string, type: string, data: Buffer | string) => { res.attachment(name.replace(/[^\w .()-]+/g, "_")); res.type(type).send(data); };

// ───────────── progress and coverage ─────────────
route("get", "/progress", { tag: T, summary: "Your progress in every subject" , query: z.object({ subjectId: z.string().optional() }) }, async ({ user, query }) => {
  const subs = await db.subject.findMany({ where: { ...(query.subjectId ? { id: query.subjectId } : { enrolments: { some: { userId: user.id } } }) }, orderBy: { order: "asc" }, include: { topics: { where: { legacy: false }, select: { id: true } } } });
  const [rows, days, st, stale, cards] = await Promise.all([db.studentProgress.findMany({ where: { userId: user.id }, include: { topic: { select: { subjectId: true, name: true } } } }), db.studyDay.findMany({ where: { userId: user.id }, orderBy: { day: "desc" }, take: 120 }), streak(user.id), staleTopics(user.id, query.subjectId), db.flashcard.groupBy({ by: ["subjectId"], where: { userId: user.id }, _count: true })]);
  return { streak: st, days: days.map((d) => d.day), stale, subjects: await Promise.all(subs.map(async (s) => {
    const mine = rows.filter((r) => r.topic.subjectId === s.id), states = Object.fromEntries(Object.values(TopicState).map((k) => [k, k === "NOT_STARTED" ? s.topics.length - mine.filter((m) => m.state !== "NOT_STARTED").length : mine.filter((m) => m.state === k).length]));
    const c = await coverageFor(s.id, mine.filter((m) => (COMPLETED_STATES as readonly string[]).includes(m.state)).map((m) => m.topicId), {} as Filters);
    return { id: s.id, code: s.code, name: s.name, topics: s.topics.length, states, tracks: { theory: mine.filter((m) => m.theory).length, numericals: mine.filter((m) => m.numericals).length, programming: mine.filter((m) => m.programming).length, diagrams: mine.filter((m) => m.diagrams).length, definitions: mine.filter((m) => m.definitions).length }, coverage: c.average, papers: c.papers.length, cards: cards.find((x) => x.subjectId === s.id)?._count ?? 0 };
  })) };
});
route("patch", "/progress/:id", { tag: T, summary: "Update your state for one topic", body: z.object({ state: z.enum(TopicState), theory: z.boolean(), numericals: z.boolean(), programming: z.boolean(), diagrams: z.boolean(), definitions: z.boolean() }).partial() }, async ({ user, p, body }) => {
  const t = await db.topic.findUnique({ where: { id: p.id } }); if (!t) throw notFound("Topic");
  const k = { userId: user.id, topicId: t.id }, row = await db.studentProgress.upsert({ where: { userId_topicId: k }, create: { ...k, ...body }, update: body }); await studied(user.id);
  return { progress: row, coverage: (await coverageFor(t.subjectId, await completedTopics(user.id, t.subjectId), {} as Filters)).average };
});
route("post", "/coverage/calculate", { tag: T, summary: "Historical marks coverage, with what-if", body: z.object({ subjectId: z.string(), topicIds: z.array(z.string()).max(500).optional(), tryTopicId: z.string().optional(), filters: filterSchema.partial().optional() }) }, async ({ user, body: b }) => coverageFor(b.subjectId, b.topicIds ?? (await completedTopics(user.id, b.subjectId)), (b.filters ?? {}) as Filters, b.tryTopicId));

// ───────────── exam dates ─────────────
route("get", "/exams", { tag: T, summary: "Your exam dates" }, ({ user }) => db.studentExam.findMany({ where: { userId: user.id }, include: { subject: { select: { code: true, name: true } } }, orderBy: { startsAt: "asc" } }));
route("post", "/exams", { tag: T, summary: "Add an exam date", body: z.object({ subjectId: z.string(), examType: z.enum(ExamType), startsAt: z.coerce.date() }) }, async ({ user, body }) => { await subject(body.subjectId); return db.studentExam.create({ data: { ...body, userId: user.id } }); });
route("delete", "/exams/:id", { tag: T, summary: "Remove an exam date" }, async ({ user, p }) => { await db.studentExam.deleteMany({ where: { id: p.id, userId: user.id } }); return { ok: true }; });

// ───────────── planner ─────────────
const planBody = z.object({ subjectId: z.string(), minutes: z.number().int().min(30).max(24 * 60), level: z.enum(["beginner", "some", "confident"]).default("some"), preference: z.enum(["balanced", "theory", "numerical"]).default("balanced"), breaks: z.boolean().default(true), moduleIds: z.array(z.string()).optional(), topicIds: z.array(z.string()).optional() });
async function build(u: AuthUser, b: z.infer<typeof planBody>) {
  const bank = await loadBank(b.subjectId), an = await subjectAnalytics(b.subjectId, {} as Filters); if (!bank.questions.length) throw bad("There are no analysed papers for this subject yet, so topics cannot be prioritised. Upload past papers first.");
  const score = new Map(an.topics.map((t) => [t.topicId, t.score])), pr = await db.studentProgress.findMany({ where: { userId: u.id, topic: { subjectId: b.subjectId } } });
  const done = expandCompleted(bank.topics, pr.filter((x) => (COMPLETED_STATES as readonly string[]).includes(x.state)).map((x) => x.topicId)), deps = await db.topicDependency.findMany({ where: { topic: { subjectId: b.subjectId } } });
  const slides = await db.pageTopicMapping.findMany({ where: { topic: { subjectId: b.subjectId }, kind: "STRONG", page: { version: { currentOf: { is: canSee(u) } } } }, include: { page: { select: { number: true, version: { select: { fileType: true, resource: { select: { id: true, title: true, category: true } } } } } } }, orderBy: { score: "desc" } });
  const qs = await db.question.findMany({ where: { id: { in: bank.questions.map((q) => q.id) } }, include: { examination: true, resource: true, topics: true } });
  const topics: PTopic[] = bank.topics.filter((t) => !t.legacy && (!b.moduleIds?.length || b.moduleIds.includes(t.moduleId ?? "")) && (!b.topicIds?.length || b.topicIds.includes(t.id))).map((t) => {
    const mine = bank.questions.filter((q) => q.topics.some((x) => x.topicId === t.id)), nums = mine.filter((q) => q.isNumerical).length;
    // Each question counts once, on the topics it is mapped to, so parent topics do not double the value.
    return { id: t.id, name: t.name, moduleNumber: bank.rawTopics.find((x) => x.id === t.id)?.module?.number ?? 99, minutes: t.minutes, value: mine.reduce((a, q) => a + (q.marks ?? 0) * q.topics.find((x) => x.topicId === t.id)!.weight, 0) / bank.exams.length, score: score.get(t.id) ?? 0, prerequisites: deps.filter((d) => d.topicId === t.id).map((d) => d.prerequisiteId), weak: pr.some((x) => x.topicId === t.id && x.state === "REVISION_REQUIRED"), numericalShare: mine.length ? nums / mine.length : 0,
      links: slides.filter((s) => s.topicId === t.id).slice(0, 3).map(({ page: g }) => ({ type: "slide", label: pageLabel(g.version.resource, g.version.fileType, g.number), to: `/read/${g.version.resource.id}?page=${g.number}` })),
      practice: qs.filter((q) => q.topics.some((x) => x.topicId === t.id)).sort((x, y) => +y.isNumerical - +x.isNumerical).slice(0, 4).map((q) => ({ label: questionLabel(q), to: `/questions/${q.id}` })) };
  });
  const input: PInput = { minutes: b.minutes, level: b.level, preference: b.preference, breaks: b.breaks, completed: [...done] }, r = plan(topics, input);
  if (!r.tasks.length) throw bad("Nothing fits: either every asked topic is already complete or the time is too short");
  const before = await coverageFor(b.subjectId, [...done], {} as Filters), after = await coverageFor(b.subjectId, [...done, ...r.chosen], {} as Filters);
  return { tasks: r.tasks, summary: { studyMinutes: r.studyMinutes, coverageBefore: before.average, coverageAfter: after.average, left: r.left.slice(0, 8).map((t) => ({ id: t.id, name: t.name, score: t.score })), papers: bank.exams.length, note: "Coverage means the share of past-paper marks on these topics. It is not a predicted score." } };
}
const fullPlan = { tasks: { orderBy: { order: "asc" as const } }, subject: { select: { code: true, name: true } } } as const;
const ownPlan = async (u: AuthUser, id: string) => { const x = await db.studyPlan.findFirst({ where: { id, userId: u.id }, include: fullPlan }); if (!x) throw notFound("Study plan"); return x; };
route("post", "/planner/generate", { tag: T, summary: "Build a timed plan from past-paper marks, prerequisites and your progress", body: planBody }, async ({ user, body }) => { const s = await subject(body.subjectId), r = await build(user, body); return db.studyPlan.create({ data: { userId: user.id, subjectId: s.id, title: `${s.code}: ${body.minutes % 60 ? `${body.minutes} minutes` : `${body.minutes / 60} hour${body.minutes === 60 ? "" : "s"}`}`, input: body, summary: r.summary, tasks: { create: r.tasks.map((t, order) => ({ ...t, order })) } }, include: fullPlan }); });
route("get", "/plans", { tag: T, summary: "Your study plans" }, ({ user }) => db.studyPlan.findMany({ where: { userId: user.id }, include: fullPlan, orderBy: { createdAt: "desc" }, take: 30 }));
route("get", "/plans/:id", { tag: T, summary: "One plan" }, ({ user, p }) => ownPlan(user, p.id));
route("delete", "/plans/:id", { tag: T, summary: "Delete a plan" }, async ({ user, p }) => { await ownPlan(user, p.id); await db.studyPlan.delete({ where: { id: p.id } }); return { ok: true }; });
route("patch", "/plans/:id/tasks/:taskId", { tag: T, summary: "Complete, skip or reopen a task", body: z.object({ status: z.enum(["TODO", "DONE", "SKIPPED"]) }) }, async ({ user, p, body }) => {
  const x = await ownPlan(user, p.id), t = x.tasks.find((y) => y.id === p.taskId); if (!t) throw notFound("Task");
  await db.studyTask.update({ where: { id: t.id }, data: body });
  if (body.status === "DONE") { await studied(user.id); if (t.topicId && t.kind !== "REVISE") { const k = { userId: user.id, topicId: t.topicId }, cur = await db.studentProgress.findUnique({ where: { userId_topicId: k } }), state = t.kind === "PRACTISE" ? "PRACTISED" as const : "UNDERSTOOD" as const; if (cur?.state !== "MASTERED" && !(cur?.state === "PRACTISED" && state === "UNDERSTOOD")) await db.studentProgress.upsert({ where: { userId_topicId: k }, create: { ...k, state }, update: { state } }); } }
  return ownPlan(user, p.id);
});
route("post", "/plans/:id/recalculate", { tag: T, summary: "Replan the remaining time; finished tasks stay", body: z.object({ minutes: z.number().int().min(30).max(24 * 60) }) }, async ({ user, p, body }) => {
  const x = await ownPlan(user, p.id), skipped = new Set(x.tasks.filter((t) => t.status === "SKIPPED").map((t) => t.topicId)), input = planBody.parse({ ...(x.input as object), minutes: body.minutes });
  if (skipped.size) input.topicIds = (input.topicIds ?? (await db.topic.findMany({ where: { subjectId: x.subjectId }, select: { id: true } })).map((t) => t.id)).filter((id) => !skipped.has(id));
  const r = await build(user, input), keep = x.tasks.filter((t) => t.status !== "TODO");
  await db.$transaction([db.studyTask.deleteMany({ where: { planId: x.id, status: "TODO" } }), db.studyTask.createMany({ data: r.tasks.map((t, i) => ({ ...t, links: t.links, planId: x.id, order: Math.max(-1, ...keep.map((k) => k.order)) + 1 + i })) }), db.studyPlan.update({ where: { id: x.id }, data: { summary: r.summary } })]);
  return ownPlan(user, p.id);
});

// ───────────── mock exams ─────────────
const hide = ({ answer, solution, ...q }: any) => q;
const ownMock = async (u: AuthUser, id: string) => { const m = await db.mockExam.findFirst({ where: { id, userId: u.id }, include: { questions: { orderBy: { order: "asc" }, include: { sourceQuestion: { include: { examination: true, resource: true } } } }, attempts: { orderBy: { startedAt: "desc" } }, subject: { select: { code: true, name: true } } } }); if (!m) throw notFound("Mock test"); return m; };
const mockView = (m: Awaited<ReturnType<typeof ownMock>>) => { const done = m.attempts.some((a) => a.submittedAt); return { ...m, questions: m.questions.map(({ sourceQuestion: s, ...q }) => ({ ...(done ? q : hide(q)), source: s ? { label: questionLabel(s), questionId: s.id } : null })), note: "Practice paper built from past questions and generated numericals. It is not an official or leaked paper." }; };
route("post", "/mock-exams/generate", { tag: T, summary: "Create a practice paper", body: z.object({ subjectId: z.string(), mode: z.enum(Object.keys(MOCK_MODES) as [string, ...string[]]), examinationId: z.string().optional(), moduleId: z.string().optional(), totalMarks: z.number().min(5).max(100).optional(), examType: z.enum(ExamType).optional(), durationMinutes: z.number().int().min(5).max(300).optional() }) }, async ({ user, body }) => {
  await subject(body.subjectId); if (body.mode === "module" && !body.moduleId) throw bad("Choose a module");
  const seed = Math.floor(Math.random() * 2 ** 31), m = await makeMock(user, { ...body, seed }); if (!m.questions.length) throw bad("No questions fit this selection");
  const row = await db.mockExam.create({ data: { userId: user.id, subjectId: body.subjectId, mode: body.mode, title: m.title, durationMinutes: body.durationMinutes ?? m.duration, totalMarks: m.total, blueprint: { ...body, seed, choiceRules: m.choiceRules } as object, questions: { create: m.questions.map((q, order) => ({ ...q, order })) } } });
  return mockView(await ownMock(user, row.id));
});
route("get", "/mock-exams", { tag: T, summary: "Your mock tests" }, ({ user }) => db.mockExam.findMany({ where: { userId: user.id }, include: { subject: { select: { code: true } }, attempts: { select: { id: true, score: true, maxScore: true, submittedAt: true }, orderBy: { startedAt: "desc" } }, _count: { select: { questions: true } } }, orderBy: { createdAt: "desc" }, take: 50 }));
route("get", "/mock-exams/:id", { tag: T, summary: "One mock test; answers appear after you submit" }, async ({ user, p }) => mockView(await ownMock(user, p.id)));
route("delete", "/mock-exams/:id", { tag: T, summary: "Delete a mock test" }, async ({ user, p }) => { await ownMock(user, p.id); await db.mockExam.delete({ where: { id: p.id } }); return { ok: true }; });
route("post", "/mock-exams/:id/attempts", { tag: T, summary: "Start, or resume the open attempt" }, async ({ user, p }) => { const m = await ownMock(user, p.id); return m.attempts.find((a) => !a.submittedAt) ?? db.studentAttempt.create({ data: { userId: user.id, mockExamId: m.id, answers: {} } }); });
const ownAttempt = async (u: AuthUser, id: string) => { const a = await db.studentAttempt.findFirst({ where: { id, userId: u.id, mockExamId: { not: null } } }); if (!a) throw notFound("Attempt"); return a; };
const answers = z.object({ answers: z.record(z.string(), z.string().max(20_000)) });
route("patch", "/attempts/:id", { tag: T, summary: "Save answers", body: answers }, async ({ user, p, body }) => { const a = await ownAttempt(user, p.id); if (a.submittedAt) throw new HttpError(409, "SUBMITTED", "This attempt was already submitted"); await db.studentAttempt.update({ where: { id: a.id }, data: body }); return { ok: true }; });
route("post", "/attempts/:id/submit", { tag: T, summary: "Submit and get an automatic estimate", body: answers }, async ({ user, p, body }) => {
  const a = await ownAttempt(user, p.id); if (a.submittedAt) return a; const m = await ownMock(user, a.mockExamId!);
  const evals: Record<string, any> = {}; for (const q of m.questions) evals[q.id] = await grade(user, q, body.answers[q.id] ?? "");
  // Internal choices: only the best option(s) of each group count, exactly as printed on the paper.
  const rules = ((m.blueprint as any).choiceRules ?? {}) as Record<string, { pick: number }>, groups = new Map<string, Map<string, number>>(); let score = 0;
  for (const q of m.questions) { const s = evals[q.id].score ?? 0; if (!q.choiceGroup) { score += s; continue; } const [g, o] = q.choiceGroup.split("|"), x = groups.get(g) ?? new Map(); x.set(o, (x.get(o) ?? 0) + s); groups.set(g, x); }
  for (const [g, x] of groups) score += [...x.values()].sort((c, d) => d - c).slice(0, rules[g]?.pick ?? 1).reduce((c, d) => c + d, 0);
  const wrong = m.questions.filter((q) => { const e = evals[q.id]; return (body.answers[q.id] ?? "").trim() && e.score !== null && e.score < q.marks / 2 && (q.answer || e.missing?.length); });
  if (wrong.length) await db.flashcard.createMany({ data: wrong.map((q) => ({ userId: user.id, subjectId: m.subjectId, topicId: q.topicIds[0], front: q.text, back: q.answer ? `${q.answer}\n\n${q.solution ?? ""}` : evals[q.id].missing.slice(0, 5).join("\n"), origin: "MISTAKE" })), skipDuplicates: true });
  await studied(user.id);
  return db.studentAttempt.update({ where: { id: a.id }, data: { answers: body.answers, submittedAt: new Date(), score, maxScore: m.totalMarks, evaluation: { questions: evals, unscored: Object.values(evals).filter((e) => e.score === null).length, mistakesToCards: wrong.length, label: "Automatic estimate. This is not an official university evaluation." } } });
});
route("get", "/mock-exams/:id/pdf", { tag: T, summary: "Printable paper, optionally with worked answers", query: z.object({ answers: z.enum(["true"]).optional() }) }, async ({ user, p, query, res }) => {
  const m = await ownMock(user, p.id); if (query.answers && !m.attempts.some((a) => a.submittedAt)) throw bad("Submit an attempt first to see the answers");
  const md = [`# ${m.subject.code} ${m.subject.name}: ${m.title}`, `Time: ${m.durationMinutes} minutes. Maximum marks: ${m.totalMarks}.`, "_Practice paper made by a student with MUJ Intelligence. Not an official university paper._"]; let g = "", o = "";
  for (const q of m.questions) { if (q.choiceGroup) { const [a, b] = q.choiceGroup.split("|"); if (a === g && b !== o) md.push("**OR**"); g = a; o = b; } md.push(`**${q.label}** ${q.text} [${q.marks} marks]`); if (query.answers) md.push(q.answer ? `Answer: ${q.answer}` : "Answer: see the lecture points in the app", ...(q.solution ? q.solution.split("\n").map((l) => `- ${l}`) : [])); }
  attach(res, `${m.subject.code}-mock.pdf`, "application/pdf", await ai.export(md.join("\n\n"), "pdf"));
});
route("post", "/answers/evaluate", { tag: T, summary: "Estimate marks for typed text, code, or a photo/PDF of an answer (field `file`)", pre: [files.single("file")], body: z.object({ questionId: z.string().optional(), subjectId: z.string().optional(), question: z.string().max(4000).optional(), marks: z.coerce.number().min(1).max(50).optional(), answer: z.string().max(20_000).default("") }) }, async ({ user, req, body }) => {
  let text = body.answer, readFrom: { confidence: number; pages: number } | null = null;
  if (req.file) { const t = sniff(req.file.buffer, fileName(req.file)); if (!["pdf", "png", "jpg", "docx"].includes(t)) throw bad("Upload a PDF, DOCX, PNG or JPG"); const x = await ai.extract(req.file.buffer, t); text = [text, ...x.pages.map((g) => g.text)].filter(Boolean).join("\n"); readFrom = { confidence: x.confidence, pages: x.pages.length }; }
  if (!text.trim()) throw bad("Write or upload an answer first");
  const q = body.questionId ? await question(user, body.questionId) : null; if (!q && !(body.question && body.subjectId)) throw bad("Choose a question");
  const topicIds = q ? q.topics.map((t) => t.topicId) : (await ai.assignTopics([{ id: "x", text: body.question! }], await (await import("../services/pipeline.ts")).bankTopics(body.subjectId!)))[0]?.topics.map((t) => t.topicId) ?? [];
  const marks = body.marks ?? q?.marks ?? 5, e = await grade(user, { text: q ? `${q.context ? q.context + " " : ""}${q.text}` : body.question!, marks, sourceQuestionId: q?.id, topicIds }, text);
  await studied(user.id); await db.studentAttempt.create({ data: { userId: user.id, questionId: q?.id, answers: { text }, evaluation: e as object, score: e.score, maxScore: marks, submittedAt: new Date() } });
  return { ...e, readText: readFrom ? text : undefined, readFrom, isCode: /[{};]\s*\n|\bint main\b|def \w+\(/.test(text) ? "Code is compared with the lecture material only. It was not compiled or run." : undefined };
});
route("get", "/solve", { tag: T, summary: "Exact working for supported numericals (computed, no AI)", query: z.object({ q: z.string().min(5).max(2000) }) }, async ({ query }) => solve(query.q));

// ───────────── notes ─────────────
const scope = z.object({ subjectId: z.string(), moduleId: z.string().optional(), topicIds: z.array(z.string()).optional(), resourceId: z.string().optional(), pages: z.array(z.number().int()).optional() });
route("post", "/ai/generate-notes", { tag: T, summary: "Compile notes with citations", body: scope.extend({ kind: z.enum(Object.keys(NOTE_KINDS) as [string, ...string[]]) }) }, async ({ user, body: { kind, ...s } }) => { await subject(s.subjectId); const n = await makeNotes(user, s, kind); return db.generatedNote.create({ data: { userId: user.id, subjectId: s.subjectId, kind, origin: "EXTRACTIVE", ...n, citations: n.citations as object[] } }); });
route("get", "/notes", { tag: T, summary: "Generated notes and your own notes" }, async ({ user }) => ({ generated: await db.generatedNote.findMany({ where: { userId: user.id }, omit: { content: true, citations: true }, include: { subject: { select: { code: true } } }, orderBy: { createdAt: "desc" } }), personal: await db.personalNote.findMany({ where: { userId: user.id }, include: { resource: { select: { title: true } }, topic: { select: { name: true } } }, orderBy: { updatedAt: "desc" } }) }));
const ownNote = async (u: AuthUser, id: string) => { const n = await db.generatedNote.findFirst({ where: { id, userId: u.id } }); if (!n) throw notFound("Note"); return n; };
route("get", "/notes/:id", { tag: T, summary: "One generated note" }, ({ user, p }) => ownNote(user, p.id));
route("patch", "/notes/:id", { tag: T, summary: "Edit a generated note", body: z.object({ title: z.string().trim().min(1).max(200), content: z.string().max(400_000) }).partial() }, async ({ user, p, body }) => { await ownNote(user, p.id); return db.generatedNote.update({ where: { id: p.id }, data: body }); });
route("delete", "/notes/:id", { tag: T, summary: "Delete a generated note" }, async ({ user, p }) => { await ownNote(user, p.id); await db.generatedNote.delete({ where: { id: p.id } }); return { ok: true }; });
route("get", "/notes/:id/export", { tag: T, summary: "Download as PDF, DOCX or Markdown", query: z.object({ format: z.enum(["pdf", "docx", "md"]) }) }, async ({ user, p, query, res }) => { const n = await ownNote(user, p.id); if (query.format === "md") attach(res, `${n.title}.md`, "text/markdown", n.content); else attach(res, `${n.title}.${query.format}`, query.format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", await ai.export(n.content, query.format)); });
route("post", "/personal-notes", { tag: T, summary: "Save your own note, optionally on a slide or topic", body: z.object({ id: z.string().optional(), content: z.string().max(20_000), resourceId: z.string().optional(), page: z.number().int().min(1).optional(), topicId: z.string().optional() }) }, async ({ user, body: { id, ...b } }) => {
  if (b.resourceId && !(await db.resource.findFirst({ where: { AND: [{ id: b.resourceId }, canSee(user)] } }))) throw notFound("Document");
  const old = id ? await db.personalNote.findFirst({ where: { id, userId: user.id } }) : b.resourceId && b.page ? await db.personalNote.findFirst({ where: { userId: user.id, resourceId: b.resourceId, page: b.page } }) : null; if (id && !old) throw notFound("Note");
  if (!b.content.trim()) { if (old) await db.personalNote.delete({ where: { id: old.id } }); return null; }
  return old ? db.personalNote.update({ where: { id: old.id }, data: { content: b.content } }) : db.personalNote.create({ data: { ...b, userId: user.id } });
});
route("delete", "/personal-notes/:id", { tag: T, summary: "Delete your own note" }, async ({ user, p }) => { await db.personalNote.deleteMany({ where: { id: p.id, userId: user.id } }); return { ok: true }; });

// ───────────── flashcards ─────────────
route("get", "/flashcards", { tag: T, summary: "Your cards", query: z.object({ subjectId: z.string().optional(), due: z.enum(["true"]).optional(), topicId: z.string().optional() }) }, async ({ user, query: q }) => { const where = { userId: user.id, ...(q.subjectId ? { subjectId: q.subjectId } : {}), ...(q.topicId ? { topicId: q.topicId } : {}) }; return { cards: await db.flashcard.findMany({ where: { ...where, ...(q.due ? { dueAt: { lte: new Date() } } : {}) }, include: { topic: { select: { name: true } }, subject: { select: { code: true } } }, orderBy: { dueAt: "asc" }, take: 500 }), total: await db.flashcard.count({ where }), due: await db.flashcard.count({ where: { ...where, dueAt: { lte: new Date() } } }) }; });
route("post", "/flashcards/generate", { tag: T, summary: "Make cards from definitions and formulas in your lectures", body: scope }, async ({ user, body }) => { await subject(body.subjectId); const r = await makeCards(user, body); if (!r.found) throw bad("No definitions or formulas were found in the lectures for this selection"); return r; });
route("post", "/flashcards", { tag: T, summary: "Add a card", body: z.object({ subjectId: z.string(), topicId: z.string().optional(), front: z.string().trim().min(1).max(1000), back: z.string().trim().min(1).max(4000) }) }, async ({ user, body }) => { await subject(body.subjectId); if (await db.flashcard.findFirst({ where: { userId: user.id, subjectId: body.subjectId, front: body.front } })) throw new HttpError(409, "EXISTS", "You already have a card with this front"); return db.flashcard.create({ data: { ...body, userId: user.id, origin: "MANUAL" } }); });
const ownCard = async (u: AuthUser, id: string) => { const c = await db.flashcard.findFirst({ where: { id, userId: u.id } }); if (!c) throw notFound("Card"); return c; };
route("patch", "/flashcards/:id", { tag: T, summary: "Edit a card", body: z.object({ front: z.string().trim().min(1).max(1000), back: z.string().trim().min(1).max(4000) }).partial() }, async ({ user, p, body }) => { await ownCard(user, p.id); return db.flashcard.update({ where: { id: p.id }, data: body }); });
route("delete", "/flashcards/:id", { tag: T, summary: "Delete a card" }, async ({ user, p }) => { await ownCard(user, p.id); await db.flashcard.delete({ where: { id: p.id } }); return { ok: true }; });
route("post", "/flashcards/:id/review", { tag: T, summary: "Grade recall (0 again, 3 hard, 4 good, 5 easy); schedules the next review with SM-2", body: z.object({ quality: z.union([z.literal(0), z.literal(3), z.literal(4), z.literal(5)]) }) }, async ({ user, p, body }) => { const n = sm2(await ownCard(user, p.id), body.quality); await studied(user.id); return db.flashcard.update({ where: { id: p.id }, data: { ...n, dueAt: new Date(Date.now() + (n.intervalDays ? n.intervalDays * 864e5 : 10 * 60_000)) } }); });
route("get", "/flashcards-export", { tag: T, summary: "CSV, or a tab-separated file that Anki imports", query: z.object({ subjectId: z.string().optional(), format: z.enum(["csv", "anki"]) }) }, async ({ user, query, res }) => {
  const c = await db.flashcard.findMany({ where: { userId: user.id, ...(query.subjectId ? { subjectId: query.subjectId } : {}) }, include: { subject: true, topic: true } });
  const src = (x: any) => x.citation?.label ?? "", h = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\t/g, " ").replace(/\n/g, "<br>");
  // A leading = + - @ would run as a formula in a spreadsheet.
  const f = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  if (query.format === "csv") attach(res, "flashcards.csv", "text/csv", "\ufeff" + ["front,back,subject,topic,source", ...c.map((x) => [x.front, x.back, x.subject.code, x.topic?.name ?? "", src(x)].map(f).join(","))].join("\r\n"));
  else attach(res, "flashcards-anki.txt", "text/plain", ["#separator:tab", "#html:true", "#tags column:3", ...c.map((x) => [h(x.front), h(x.back) + (src(x) ? `<br><small>${h(src(x))}</small>` : ""), x.subject.code].join("\t"))].join("\n"));
});

// ───────────── bookmarks ─────────────
route("get", "/bookmarks", { tag: T, summary: "Bookmarked pages, questions and documents" }, async ({ user }) => {
  const b = await db.bookmark.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }), of = (t: string) => b.filter((x) => x.targetType === t).map((x) => x.targetId.split(":")[0]);
  const [res, qs] = await Promise.all([db.resource.findMany({ where: { AND: [{ id: { in: [...of("PAGE"), ...of("RESOURCE")] } }, canSee(user)] }, select: { id: true, title: true, category: true, subject: { select: { code: true } }, currentVersion: { select: { fileType: true, pages: { select: { number: true, title: true } } } } } }), db.question.findMany({ where: { id: { in: of("QUESTION") }, resource: canSee(user) }, include: { examination: true, resource: true } })]);
  return b.map((x) => { const [id, n] = x.targetId.split(":");
    if (x.targetType === "QUESTION") { const q = qs.find((y) => y.id === id); return q && { ...x, title: q.text, subtitle: questionLabel(q), to: `/questions/${q.id}` }; }
    const r = res.find((y) => y.id === id); return r && { ...x, title: n ? r.currentVersion?.pages.find((g) => g.number === Number(n))?.title ?? r.title : r.title, subtitle: n ? pageLabel(r, r.currentVersion?.fileType ?? "", Number(n)) : r.subject.code, to: `/read/${r.id}${n ? `?page=${n}` : ""}` }; }).filter((x) => !!x);
});
route("post", "/bookmarks/toggle", { tag: T, summary: "Add or remove a bookmark (PAGE target is documentId:page)", body: z.object({ targetType: z.enum(["PAGE", "QUESTION", "RESOURCE"]), targetId: z.string().max(100) }) }, async ({ user, body }) => { const k = { userId: user.id, ...body }, old = await db.bookmark.deleteMany({ where: k }); if (!old.count) await db.bookmark.create({ data: k }); return { bookmarked: !old.count }; });

