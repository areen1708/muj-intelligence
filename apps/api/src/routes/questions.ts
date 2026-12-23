import { z } from "zod";
import { SIMILARITY_LABEL } from "@muj/shared";
import { atLeast, canSee, type AuthUser } from "../lib/auth.ts";
import { audit, db } from "../lib/db.ts";
import { notFound } from "../lib/errors.ts";
import { route } from "../lib/router.ts";
import { answerPoints } from "../services/generate.ts";
import { solve } from "../services/solvers.ts";
import { questionInclude, slimQuestion } from "./academics.ts";

const T = "Questions";
export async function question(u: AuthUser, id: string) { const q = await db.question.findFirst({ where: { id, resource: canSee(u) }, include: { ...questionInclude, subject: { select: { id: true, code: true, name: true } } } }); if (!q) throw notFound("Question"); return q; }
async function similar(u: AuthUser, id: string) {
  const inc = { include: questionInclude }, vis = { resource: canSee(u), reviewStatus: { not: "REJECTED" as const } };
  const rows = await db.questionSimilarity.findMany({ where: { OR: [{ aId: id, b: vis }, { bId: id, a: vis }] }, include: { a: inc, b: inc }, orderBy: { score: "desc" }, take: 30 });
  return rows.map((r) => ({ category: r.category, label: SIMILARITY_LABEL[r.category], score: r.score, question: slimQuestion(r.aId === id ? r.b : r.a) }));
}
const slides = async (u: AuthUser, id: string) => (await db.questionPageMapping.findMany({ where: { questionId: id, status: { not: "REJECTED" }, page: { version: { currentOf: { is: canSee(u) } } } }, include: { page: { select: { id: true, number: true, title: true, version: { select: { fileType: true, resource: { select: { id: true, title: true } } } } } } }, orderBy: { score: "desc" } }))
  .map((m) => ({ kind: m.kind, score: m.score, pageId: m.pageId, page: m.page.number, title: m.page.title, resourceId: m.page.version.resource.id, document: m.page.version.resource.title }));
route("get", "/questions/:id", { tag: T, summary: "One question with similar questions and explaining slides" }, async ({ user, p }) => { const q = await question(user, p.id); return { ...slimQuestion(q), subject: q.subject, similar: await similar(user, q.id), slides: await slides(user, q.id) }; });
route("get", "/questions/:id/similar", { tag: T, summary: "Similar questions, labelled by kind" }, async ({ user, p }) => { await question(user, p.id); return similar(user, p.id); });
route("get", "/questions/:id/slides", { tag: T, summary: "Lecture slides that explain this question" }, async ({ user, p }) => { await question(user, p.id); return slides(user, p.id); });
route("get", "/questions/:id/solutions", { tag: T, summary: "Computed working, contributed solutions and lecture points" }, async ({ user, p }) => {
  const q = await question(user, p.id), s = await db.solution.findMany({ where: { questionId: q.id, status: atLeast(user, "REVIEWER") ? { not: "REJECTED" } : "APPROVED" } });
  return { computed: solve(q.text), solutions: s, points: await answerPoints(user, q.id, q.topics.map((t) => t.topicId)), note: "None of these is an official MUJ solution unless it is marked Official." };
});
route("post", "/questions/:id/solutions", { tag: T, summary: "Propose a solution; a reviewer has to approve it", role: "CONTRIBUTOR", body: z.object({ content: z.string().trim().min(10).max(20_000), official: z.boolean().default(false) }) }, async ({ user, p, body }) => {
  const q = await question(user, p.id), rev = atLeast(user, "REVIEWER");
  const s = await db.solution.create({ data: { questionId: q.id, content: body.content, kind: body.official && rev ? "OFFICIAL" : "CONTRIBUTED", status: rev ? "APPROVED" : "AUTO" } }); await audit(user.id, "solution.create", s.id); return s;
});
