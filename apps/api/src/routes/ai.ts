import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { cfg } from "../config.ts";
import { TUTOR_MODES } from "@muj/shared";
import { db } from "../lib/db.ts";
import { notFound } from "../lib/errors.ts";
import { route } from "../lib/router.ts";
import { answer, type Ask } from "../services/tutor.ts";
import { aiAvailable, aiLeft } from "../services/llm.ts";

const T = "AI tutor";
const limit = rateLimit({ windowMs: 60_000, limit: cfg.NODE_ENV === "test" ? 10_000 : 20, keyGenerator: (r: any) => r.user.id, message: { error: { code: "RATE_LIMITED", message: "Slow down a little: at most 20 questions per minute." } } });
const ask = z.object({ subjectId: z.string(), message: z.string().trim().min(1).max(4000), mode: z.enum(Object.keys(TUTOR_MODES) as [string, ...string[]]).default("beginner"), language: z.enum(["hinglish", "english", "hindi"]).optional(), resourceId: z.string().optional(), page: z.number().int().optional(), questionId: z.string().optional(), topicId: z.string().optional(), selection: z.string().max(3000).optional(), ai: z.boolean().optional() });
const chat = z.object({ ...ask.shape, conversationId: z.string().optional() });
async function reply(user: any, body: z.infer<typeof chat>) {
  const { conversationId, ...a } = body; if (!(await db.subject.findUnique({ where: { id: a.subjectId } }))) throw notFound("Subject");
  const c = conversationId ? await db.aiConversation.findFirst({ where: { id: conversationId, userId: user.id }, include: { messages: { orderBy: { createdAt: "desc" }, take: 30, include: { citations: { select: { resourceId: true } } } } } }) : null; if (conversationId && !c) throw notFound("Conversation");
  // An earlier answer that quoted a private document must not reach an outside AI provider by the back door.
  const quoted = c?.messages.flatMap((m) => m.citations.map((x) => x.resourceId)) ?? [], hidden = new Set((quoted.length ? await db.resource.findMany({ where: { id: { in: quoted }, visibility: { not: "PUBLIC" } }, select: { id: true } }) : []).map((x) => x.id));
  const q: Ask = { ...a, language: a.language ?? user.language, history: c?.messages.reverse().map((m) => ({ role: m.role as any, content: m.content, private: m.citations.some((x) => hidden.has(x.resourceId)) })) }, r = await answer(user, q);
  const conv = c ?? (await db.aiConversation.create({ data: { userId: user.id, subjectId: a.subjectId, title: a.message.slice(0, 80) } }));
  await db.aiMessage.create({ data: { conversationId: conv.id, role: "user", content: a.message, mode: a.mode, language: q.language } });
  const m = await db.aiMessage.create({ data: { conversationId: conv.id, role: "assistant", content: r.text, mode: a.mode, language: q.language, engine: r.engine, meta: { supported: r.supported, notes: r.notes, ...(r.cacheKey && { cacheKey: r.cacheKey }) }, citations: { create: r.citations.map((s) => ({ marker: s.marker, label: s.label, resourceId: s.resourceId, versionId: s.versionId, page: s.page, questionId: s.questionId, snippet: s.text.slice(0, 400) })) } }, include: { citations: { orderBy: { marker: "asc" } } } });
  await db.aiConversation.update({ where: { id: conv.id }, data: { updatedAt: new Date() } });
  return { conversationId: conv.id, message: m };
}
route("post", "/ai/chat", { tag: T, summary: "Ask the tutor. Answers cite your material.", pre: [limit], body: chat }, ({ user, body }) => reply(user, body));
route("post", "/ai/explain", { tag: T, summary: "Explain a question, a slide or selected text", pre: [limit], body: chat.partial({ message: true }) }, ({ user, body }) => reply(user, { ...body, message: body.message ?? (body.questionId ? "Explain how to answer this question" : body.selection ? `Explain: ${body.selection.slice(0, 300)}` : "Explain this slide") } as z.infer<typeof chat>));
route("get", "/ai/status", { tag: T, summary: "Whether an AI model is connected, and how many answers are left today" }, async ({ user }) => ({ available: aiAvailable(), left: await aiLeft(user.id, user.role), limit: cfg.AI_DAILY_LIMIT }));
route("get", "/ai/conversations", { tag: T, summary: "Your chats" }, ({ user }) => db.aiConversation.findMany({ where: { userId: user.id }, include: { subject: { select: { code: true } } }, orderBy: { updatedAt: "desc" }, take: 50 }));
route("get", "/ai/conversations/:id", { tag: T, summary: "One chat" }, async ({ user, p }) => { const c = await db.aiConversation.findFirst({ where: { id: p.id, userId: user.id }, include: { messages: { orderBy: { createdAt: "asc" }, include: { citations: { orderBy: { marker: "asc" } } } } } }); if (!c) throw notFound("Conversation"); return c; });
route("delete", "/ai/conversations/:id", { tag: T, summary: "Delete a chat" }, async ({ user, p }) => { await db.aiConversation.deleteMany({ where: { id: p.id, userId: user.id } }); return { ok: true }; });
