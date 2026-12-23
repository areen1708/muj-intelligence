/** Removes the synthetic demo documents and everything derived from them, and puts the official syllabus back. */
import { audit, db } from "../lib/db.ts";
import { seedCatalogue } from "../scripts/catalogue.ts";
import { enqueue } from "./jobs.ts";
import { removeResource } from "./uploads.ts";

export async function removeDemo(userId: string | null) {
  const demo = await db.resource.findMany({ where: { isDemo: true }, select: { id: true, subjectId: true, category: true, questions: { select: { id: true } } } });
  if (!demo.length) return { documents: 0, derived: 0 };
  const ids = demo.map((r) => r.id), questions = demo.flatMap((r) => r.questions.map((q) => q.id)), subjectIds = [...new Set(demo.map((r) => r.subjectId))], cites = (json: unknown) => { const s = JSON.stringify(json ?? null); return ids.some((id) => s.includes(id)); };
  // Study data that quotes demo documents would point nowhere afterwards. Everything a person wrote alone stays.
  const pick = async (rows: Promise<{ id: string; ref: unknown }[]>) => (await rows).filter((r) => cites(r.ref)).map((r) => r.id), inSubject = { subjectId: { in: subjectIds } };
  const cards = await pick(db.flashcard.findMany({ where: { ...inSubject, origin: { not: "MANUAL" } } }).then((x) => x.map((r) => ({ id: r.id, ref: r.citation }))));
  const notes = await pick(db.generatedNote.findMany({ where: inSubject }).then((x) => x.map((r) => ({ id: r.id, ref: r.citations }))));
  const plans = await pick(db.studyPlan.findMany({ where: inSubject, include: { tasks: { select: { links: true } } } }).then((x) => x.map((r) => ({ id: r.id, ref: r.tasks }))));
  const n = [
    await db.mockExam.deleteMany({ where: { questions: { some: { sourceQuestionId: { in: questions } } } } }), await db.flashcard.deleteMany({ where: { OR: [{ id: { in: cards } }, { ...inSubject, origin: "MISTAKE" }] } }), await db.generatedNote.deleteMany({ where: { id: { in: notes } } }), await db.studyPlan.deleteMany({ where: { id: { in: plans } } }),
    await db.aiConversation.deleteMany({ where: { messages: { some: { citations: { some: { resourceId: { in: ids } } } } } } }), await db.bookmark.deleteMany({ where: { OR: [{ targetType: "QUESTION", targetId: { in: questions } }, { targetId: { in: ids } }, ...ids.map((id) => ({ targetType: "PAGE", targetId: { startsWith: `${id}:` } }))] } }),
  ].reduce((a, r) => a + r.count, 0);
  for (const id of ids) await removeResource(id);
  // A demo handout may have moved, renamed or added topics. Rebuild those subjects from the official syllabus and keep progress by topic.
  const rebuild = [...new Set(demo.filter((r) => r.category === "HANDOUT").map((r) => r.subjectId))], progress = await db.studentProgress.findMany({ where: { topic: { subjectId: { in: rebuild } } }, include: { topic: { select: { key: true, subjectId: true } } } });
  for (const subjectId of rebuild) { await db.topic.deleteMany({ where: { subjectId, origin: { not: "ADMIN" } } }); await db.module.deleteMany({ where: { subjectId, topics: { none: {} } } }); }
  if (rebuild.length) {
    const kept = await db.topic.findMany({ where: { subjectId: { in: rebuild }, origin: "ADMIN" }, include: { aliases: true } }); // the seed fills empty subjects only, so set these aside
    await db.topic.deleteMany({ where: { id: { in: kept.map((t) => t.id) } } }); await db.module.deleteMany({ where: { subjectId: { in: rebuild } } });
    await seedCatalogue();
    for (const { id, subjectId, name, key, order, aliases } of kept) await db.topic.upsert({ where: { subjectId_key: { subjectId, key } }, create: { id, subjectId, name, key, order, origin: "ADMIN", status: "APPROVED", aliases: { createMany: { data: aliases.map(({ alias, normalised, origin }) => ({ alias, normalised, origin })) } } }, update: {} });
    const now = new Map((await db.topic.findMany({ where: { subjectId: { in: rebuild } }, select: { id: true, key: true, subjectId: true } })).map((t) => [t.subjectId + t.key, t.id]));
    await db.studentProgress.createMany({ data: progress.flatMap(({ topic, topicId: _t, ...p }) => { const id = now.get(topic.subjectId + topic.key); return id ? [{ ...p, topicId: id }] : []; }), skipDuplicates: true });
  }
  for (const v of await db.resourceVersion.findMany({ where: { currentOf: inSubject } })) await enqueue("PROCESS_DOCUMENT", { versionId: v.id, subjectId: (await db.resource.findUniqueOrThrow({ where: { id: v.resourceId } })).subjectId }); // private files: link them to the restored topics
  await audit(userId, "demo.remove", "demo", { documents: ids.length, derived: n });
  return { documents: ids.length, derived: n };
}
