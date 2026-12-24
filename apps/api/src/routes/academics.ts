import { z } from "zod";
import { canSee, type AuthUser } from "../lib/auth.ts";
import { day, streak } from "../lib/activity.ts";
import { db } from "../lib/db.ts";
import { notFound } from "../lib/errors.ts";
import { page, paged, route, skip } from "../lib/router.ts";
import { completedTopics, coverageFor, filterSchema, subjectAnalytics, type Filters } from "../services/analytics.ts";
import { descendants } from "../services/stats.ts";

const T = "Academics";
route("get", "/universities", { tag: T, summary: "Universities (MUJ only)" }, () => db.university.findMany({ select: { id: true, name: true, shortName: true } }));
route("get", "/branches", { tag: T, summary: "Branches (B.Tech CSE only)" }, () => db.branch.findMany({ include: { degree: { select: { name: true } } } }));
route("get", "/semesters", { tag: T, summary: "Semesters (Semester 4 only)" }, () => db.semester.findMany());
const subjectSelect = { id: true, code: true, name: true, codeConfirmed: true, previousCodes: true, kind: true, credits: true, ltp: true, sourceUrl: true, sourceNote: true } as const;
route("get", "/subjects", { tag: T, summary: "The Semester 4 catalogue with this student's coverage" }, async ({ user }) => {
  const rows = await db.subject.findMany({ select: { ...subjectSelect, enrolments: { where: { userId: user.id } }, _count: { select: { topics: { where: { legacy: false } } } } }, orderBy: [{ order: "asc" }, { code: "asc" }] });
  return Promise.all(rows.map(async ({ enrolments, _count, ...s }) => {
    const [papers, questions, materials, done, dem] = await Promise.all([
      db.examination.count({ where: { subjectId: s.id, duplicateOfId: null, reviewStatus: { not: "REJECTED" }, resource: { visibility: "PUBLIC" }, questions: { some: {} } } }),
      db.question.count({ where: { subjectId: s.id, source: "EXAM", reviewStatus: { not: "REJECTED" }, resource: { visibility: "PUBLIC" }, examination: { duplicateOfId: null } } }),
      db.resource.count({ where: { subjectId: s.id, currentVersionId: { not: null }, ...canSee(user) } }), completedTopics(user.id, s.id), db.resource.count({ where: { subjectId: s.id, isDemo: true, visibility: "PUBLIC" } })]);
    return { ...s, enrolled: enrolments.length > 0, topics: _count.topics, completedTopics: done.length, papers, questions, materials, demo: dem > 0, coverage: papers ? (await coverageFor(s.id, done, {} as Filters)).average : null };
  }));
});
route("put", "/subjects/:id/enrolment", { tag: T, summary: "Show or hide a subject in My Subjects", body: z.object({ enrolled: z.boolean() }) }, async ({ user, p, body }) => {
  if (!(await db.subject.findUnique({ where: { id: p.id } }))) throw notFound("Subject");
  if (body.enrolled) await db.enrolment.createMany({ data: [{ userId: user.id, subjectId: p.id }], skipDuplicates: true }); else await db.enrolment.deleteMany({ where: { userId: user.id, subjectId: p.id } });
  return body;
});
route("get", "/subjects/:id", { tag: T, summary: "One subject with modules" }, async ({ p }) => {
  const s = await db.subject.findUnique({ where: { id: p.id }, select: { ...subjectSelect, modules: { orderBy: [{ legacy: "asc" }, { number: "asc" }], select: { id: true, number: true, title: true, legacy: true } }, offerings: { include: { curriculumVersion: true, semester: true } } } });
  if (!s) throw notFound("Subject"); return s;
});
route("get", "/subjects/:id/resources", { tag: T, summary: "Documents you may open", query: z.object({ ...page, category: z.string().optional(), mine: z.enum(["true", "false"]).optional() }) }, async ({ user, p, query }) => {
  const where = { AND: [{ subjectId: p.id }, canSee(user), query.category ? { category: { in: query.category.split(",") as any } } : {}, query.mine === "true" ? { ownerId: user.id } : {}] };
  const [rows, total] = await Promise.all([db.resource.findMany({ where, ...skip(query), orderBy: [{ category: "asc" }, { title: "asc" }], include: { currentVersion: { select: { id: true, version: true, pageCount: true, fileType: true, status: true, statusDetail: true, ocrUsed: true } }, versions: { orderBy: { version: "desc" }, take: 1, select: { version: true, status: true, statusDetail: true, jobs: { orderBy: { createdAt: "desc" }, take: 1, select: { stage: true, status: true } } } }, examination: { select: { examType: true, academicYear: true, paper: true, duplicateOfId: true } }, _count: { select: { questions: true } } } }), db.resource.count({ where })]);
  return paged(rows.map(({ versions, ...r }) => ({ ...r, latest: versions[0], own: r.ownerId === user.id, ownerId: undefined })), total, query);
});
route("get", "/subjects/:id/questions", { tag: T, summary: "Question bank with filters", query: z.object({ ...page, q: z.string().trim().max(200).optional(), source: z.enum(["EXAM", "ASSIGNMENT", "TUTORIAL"]).optional(), topicId: z.string().optional(), examinationId: z.string().optional(), examType: z.string().optional(), year: z.string().optional(), marks: z.coerce.number().optional(), numerical: z.enum(["true", "false"]).optional(), type: z.string().optional(), bloom: z.string().optional(), repeated: z.enum(["true"]).optional(), clusterId: z.string().optional(), unmapped: z.enum(["true"]).optional(), includeDuplicates: z.enum(["true"]).optional() }) }, async ({ user, p, query: q }) => {
  let topicIds: string[] | undefined;
  if (q.topicId) topicIds = [...(descendants(await db.topic.findMany({ where: { subjectId: p.id }, select: { id: true, parentId: true } })).get(q.topicId) ?? [q.topicId])];
  let clusters: string[] | undefined;
  if (q.repeated) clusters = (await db.$queryRaw<{ id: string }[]>`SELECT q."clusterId" id FROM "Question" q JOIN "Examination" e ON e.id = q."examinationId" JOIN "Resource" r ON r.id = q."resourceId" WHERE q."subjectId" = ${p.id} AND q."clusterId" IS NOT NULL AND e."duplicateOfId" IS NULL AND r.visibility = 'PUBLIC' GROUP BY 1 HAVING count(DISTINCT q."examinationId") > 1`).map((x) => x.id);
  const ex = { ...(q.examType ? { examType: q.examType as any } : {}), ...(q.year ? { academicYear: q.year } : {}), ...(q.includeDuplicates ? {} : { duplicateOfId: null }) };
  const where = { AND: [{ subjectId: p.id, reviewStatus: { not: "REJECTED" as const }, resource: canSee(user) }, q.source === "EXAM" || q.examType || q.year ? { examination: ex } : q.includeDuplicates ? {} : { OR: [{ examinationId: null }, { examination: { duplicateOfId: null } }] },
    { ...(q.q ? { text: { contains: q.q, mode: "insensitive" as const } } : {}), ...(q.source ? { source: q.source } : {}), ...(topicIds ? { topics: { some: { topicId: { in: topicIds } } } } : {}), ...(q.examinationId ? { examinationId: q.examinationId } : {}), ...(q.marks ? { marks: q.marks } : {}), ...(q.numerical ? { isNumerical: q.numerical === "true" } : {}), ...(q.type ? { type: q.type } : {}), ...(q.bloom ? { bloom: q.bloom === "Unknown" ? null : q.bloom } : {}), ...(clusters ? { clusterId: { in: clusters } } : {}), ...(q.clusterId ? { clusterId: q.clusterId } : {}), ...(q.unmapped ? { topics: { none: {} } } : {}) }] };
  const [rows, total] = await Promise.all([db.question.findMany({ where, ...skip(q), include: questionInclude, orderBy: [{ examination: { academicYear: "desc" } }, { resourceId: "asc" }, { order: "asc" }] }), db.question.count({ where })]);
  return paged(rows.map(slimQuestion), total, q);
});
export const questionInclude = { examination: { select: { id: true, examType: true, academicYear: true, paper: true, duplicateOfId: true } }, resource: { select: { id: true, title: true, category: true, visibility: true, isDemo: true } }, topics: { include: { topic: { select: { id: true, name: true } } }, orderBy: { weight: "desc" as const } }, cluster: { select: { id: true, label: true, _count: { select: { questions: true } } } } } as const;
export const slimQuestion = ({ extracted, topics, ...q }: any) => ({ ...q, topics: topics.map((t: any) => ({ id: t.topicId, name: t.topic.name, isPrimary: t.isPrimary, confidence: t.confidence, method: t.method })) });

async function topicRows(u: AuthUser, id: string, f: Filters) {
  const [an, topics, pr] = await Promise.all([subjectAnalytics(id, f), db.topic.findMany({ where: { subjectId: id, status: { not: "REJECTED" } }, include: { module: true, aliases: { select: { alias: true } }, prerequisites: { select: { prerequisite: { select: { id: true, name: true } } } } }, orderBy: { order: "asc" } }), db.studentProgress.findMany({ where: { userId: u.id, topic: { subjectId: id } } })]);
  const stat = new Map(an.topics.map((t) => [t.topicId, t])), pm = new Map(pr.map((x) => [x.topicId, x]));
  return topics.map((t) => ({ id: t.id, name: t.name, parentId: t.parentId, module: t.module && { id: t.module.id, number: t.module.number, title: t.module.title }, legacy: t.legacy, lectures: t.lectures, aliases: t.aliases.map((a) => a.alias), prerequisites: t.prerequisites.map((x) => x.prerequisite), stat: stat.get(t.id) ?? null, progress: pm.get(t.id) ?? null }));
}
route("get", "/subjects/:id/topics", { tag: T, summary: "Topic tree with statistics and your progress", query: filterSchema }, ({ user, p, query }) => topicRows(user, p.id, query));
route("get", "/subjects/:id/analytics", { tag: T, summary: "Exam statistics (deterministic, no AI)", query: filterSchema }, ({ p, query }) => subjectAnalytics(p.id, query));
route("get", "/subjects/:id/importance", { tag: T, summary: "Topic scores with their components and reasons", query: filterSchema }, async ({ p, query }) => { const a = await subjectAnalytics(p.id, query); return { weights: a.weights, summary: a.summary, topics: a.topics }; });
route("get", "/subjects/:id/heatmap", { tag: T, summary: "Topic by paper heatmap", query: filterSchema }, async ({ p, query }) => (await subjectAnalytics(p.id, query)).heatmap);
route("get", "/subjects/:id/clusters", { tag: T, summary: "Repeated question patterns" }, async ({ p }) => {
  const c = await db.questionCluster.findMany({ where: { subjectId: p.id }, include: { questions: { where: { resource: { visibility: "PUBLIC" } }, include: questionInclude } } });
  return c.map((x) => ({ ...x, questions: x.questions.map(slimQuestion), papers: new Set(x.questions.map((q) => q.examinationId).filter(Boolean)).size })).sort((a, b) => b.papers - a.papers || b.questions.length - a.questions.length);
});

/** Everything the reader's side panel shows for one topic. */
route("get", "/topics/:id", { tag: T, summary: "Topic evidence: statistics, exact questions, slides and prerequisites", query: filterSchema }, async ({ user, p, query }) => {
  const t = await db.topic.findUnique({ where: { id: p.id }, include: { module: true, subject: { select: { id: true, code: true, name: true } }, aliases: { select: { alias: true, origin: true } }, prerequisites: { select: { prerequisite: { select: { id: true, name: true } } } }, children: { select: { id: true, name: true } } } });
  if (!t) throw notFound("Topic");
  const an = await subjectAnalytics(t.subjectId, query), stat = an.topics.find((x) => x.topicId === t.id) ?? null;
  const ids = [...(descendants(await db.topic.findMany({ where: { subjectId: t.subjectId }, select: { id: true, parentId: true } })).get(t.id) ?? [])];
  const [exam, coursework, slides, progress] = await Promise.all([
    db.question.findMany({ where: { id: { in: stat?.questionIds ?? [] } }, include: questionInclude, orderBy: [{ examination: { academicYear: "desc" } }, { order: "asc" }] }),
    db.question.findMany({ where: { source: { not: "EXAM" }, reviewStatus: { not: "REJECTED" }, topics: { some: { topicId: { in: ids } } }, resource: canSee(user) }, include: questionInclude }),
    db.pageTopicMapping.findMany({ where: { topicId: { in: ids }, kind: "STRONG", page: { version: { currentOf: { is: canSee(user) } } } }, include: { page: { select: { id: true, number: true, title: true, version: { select: { fileType: true, resource: { select: { id: true, title: true } } } } } } }, orderBy: { score: "desc" }, take: 20 }),
    db.studentProgress.findUnique({ where: { userId_topicId: { userId: user.id, topicId: t.id } } })]);
  return { id: t.id, name: t.name, legacy: t.legacy, module: t.module, subject: t.subject, aliases: t.aliases, prerequisites: t.prerequisites.map((x) => x.prerequisite), children: t.children, stat, questions: exam.map(slimQuestion), coursework: coursework.map(slimQuestion), progress,
    slides: [...new Map(slides.map((s) => [s.page.id, { pageId: s.page.id, page: s.page.number, title: s.page.title, resourceId: s.page.version.resource.id, document: s.page.version.resource.title }])).values()] };
});

route("get", "/home", { tag: T, summary: "Dashboard: exams, recent documents, due reviews, streak and next best topic" }, async ({ user }) => {
  const now = new Date();
  const [exams, recent, due, st, plan, mocks, stale, enrol] = await Promise.all([
    db.studentExam.findMany({ where: { userId: user.id, startsAt: { gte: now } }, include: { subject: { select: { code: true, name: true } } }, orderBy: { startsAt: "asc" }, take: 5 }),
    db.recentView.findMany({ where: { userId: user.id, resource: canSee(user) }, include: { resource: { select: { title: true, category: true, subject: { select: { code: true } }, currentVersion: { select: { pageCount: true } } } } }, orderBy: { viewedAt: "desc" }, take: 5 }),
    db.flashcard.count({ where: { userId: user.id, dueAt: { lte: now } } }), streak(user.id),
    db.studyPlan.findFirst({ where: { userId: user.id, tasks: { some: { status: "TODO" } } }, include: { tasks: { orderBy: { order: "asc" } }, subject: { select: { code: true, name: true } } }, orderBy: { createdAt: "desc" } }),
    db.studentAttempt.findMany({ where: { userId: user.id, submittedAt: { not: null }, mockExamId: { not: null } }, include: { mockExam: { select: { title: true, subject: { select: { code: true } } } } }, orderBy: { submittedAt: "desc" }, take: 3 }), staleTopics(user.id),
    db.enrolment.findMany({ where: { userId: user.id }, select: { subjectId: true } })]);
  // Best next topic across subjects that have papers, soonest exam first.
  const withPapers = (await db.examination.groupBy({ by: ["subjectId"], where: { subjectId: { in: enrol.map((e) => e.subjectId) }, resource: { visibility: "PUBLIC" }, duplicateOfId: null } })).map((x) => x.subjectId);
  const focus = exams.map((e) => e.subjectId).find((s) => withPapers.includes(s)) ?? withPapers[0];
  const cov = focus ? await coverageFor(focus, await completedTopics(user.id, focus), {} as Filters) : null;
  return { today: day(), exams, recent, dueCards: due, streak: st, plan, mocks: mocks.map(({ answers, evaluation, ...m }) => m), staleTopics: stale, focus: focus && cov ? { subjectId: focus, coverage: cov.average, next: cov.next.slice(0, 3) } : null };
});
/** Topics to look at again: marked for revision, or untouched for 7 / 14 / 30 days depending on how well they were known. */
export async function staleTopics(userId: string, subjectId?: string) {
  const ago = (d: number) => new Date(Date.now() - d * 864e5);
  const r = await db.studentProgress.findMany({ where: { userId, ...(subjectId ? { topic: { subjectId } } : {}), OR: [{ state: "REVISION_REQUIRED" }, { state: "UNDERSTOOD", updatedAt: { lt: ago(7) } }, { state: "PRACTISED", updatedAt: { lt: ago(14) } }, { state: "MASTERED", updatedAt: { lt: ago(30) } }] }, include: { topic: { select: { id: true, name: true, subject: { select: { id: true, code: true } } } } }, orderBy: { updatedAt: "asc" }, take: 12 });
  return r.map((x) => ({ ...x.topic, state: x.state, updatedAt: x.updatedAt }));
}
