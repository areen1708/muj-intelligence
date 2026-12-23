/** Seeds the verified MUJ B.Tech CSE Semester 4 catalogue. Safe to run repeatedly; never touches uploaded material. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ai } from "../lib/ai.ts";
import { db, saveVectors } from "../lib/db.ts";
import { bankTopics } from "../services/pipeline.ts";

export type Catalogue = { subjects: { code: string; name: string; kind: string; ltp: string | null; credits: number; confirmed: boolean; previousCodes: string[]; modules: [string, string][] }[]; [k: string]: any };
export const catalogue = async (): Promise<Catalogue> => JSON.parse(await readFile(path.join(import.meta.dirname, "../data/semester4.json"), "utf8"));

export async function seedCatalogue() {
  const c = await catalogue();
  const uni = await db.university.upsert({ where: { shortName: c.university.shortName }, create: c.university, update: { name: c.university.name } });
  const degree = await db.degree.upsert({ where: { universityId_name: { universityId: uni.id, name: c.degree } }, create: { universityId: uni.id, name: c.degree }, update: {} });
  const branch = await db.branch.upsert({ where: { degreeId_code: { degreeId: degree.id, code: c.branch.code } }, create: { degreeId: degree.id, ...c.branch }, update: {} });
  const semester = await db.semester.upsert({ where: { universityId_number_cycle: { universityId: uni.id, number: c.semester.number, cycle: "" } }, create: { universityId: uni.id, ...c.semester }, update: {} });
  const cur = await db.curriculumVersion.upsert({ where: { universityId_name: { universityId: uni.id, name: c.curriculum.name } }, create: { universityId: uni.id, ...c.curriculum, isCurrent: true }, update: {} });
  for (const [i, s] of c.subjects.entries()) {
    const data = { name: s.name, kind: s.kind, ltp: s.ltp, credits: s.credits, codeConfirmed: s.confirmed, previousCodes: s.previousCodes, order: i, sourceUrl: c.verification.syllabus, sourceNote: s.confirmed ? `Verified on ${c.verification.checkedOn} against the official MUJ syllabus` : "The official scheme lists this course with a placeholder code" };
    // An administrator may have confirmed or corrected this subject since; keep their version.
    const old = await db.subject.findFirst({ where: { universityId: uni.id, name: s.name } });
    const subject = old ?? (await db.subject.create({ data: { ...data, universityId: uni.id, code: s.code } }));
    if (!(await db.subjectOffering.findFirst({ where: { subjectId: subject.id } }))) await db.subjectOffering.create({ data: { subjectId: subject.id, semesterId: semester.id, branchId: branch.id, curriculumVersionId: cur.id } });
    if (await db.topic.count({ where: { subjectId: subject.id } })) continue;
    // Reuse the handout parser so official topics, subtopics and aliases follow the same rules as uploads.
    const block = (kind: string, text: string, order: number) => ({ order, kind, level: 0, text, words: [], bbox: [0, 0, 1, 1], confidence: 1 });
    const parsed = await ai.parseSyllabus([{ blocks: s.modules.flatMap(([t, body], n) => [block("heading", `Module ${n + 1}: ${t}`, 2 * n), block("paragraph", body, 2 * n + 1)]) } as any]);
    let order = 0; const ids = new Map<string, string>();
    for (const m of parsed.modules) {
      const mod = await db.module.create({ data: { subjectId: subject.id, curriculumVersionId: cur.id, number: m.number, title: m.title } });
      const put = async (t: any, parentId: string | null) => {
        const keys = await ai.normalise(t.aliases.map((a: any) => a.alias));
        const row = await db.topic.create({ data: { subjectId: subject.id, moduleId: mod.id, parentId, name: t.name, key: t.key, order: order++, origin: "OFFICIAL", status: "APPROVED", aliases: { createMany: { data: t.aliases.map((a: any, i: number) => ({ alias: a.alias, origin: a.origin, normalised: keys[i] })), skipDuplicates: true } } } });
        ids.set(t.name, row.id); for (const x of t.children) await put(x, row.id);
      };
      for (const t of m.topics) await put(t, null);
    }
    await db.topicDependency.createMany({ data: parsed.dependencies.filter((d) => ids.has(d.topic) && ids.has(d.prerequisite)).map((d) => ({ topicId: ids.get(d.topic)!, prerequisiteId: ids.get(d.prerequisite)! })), skipDuplicates: true });
    const bank = await bankTopics(subject.id); if (bank.length) { const v = await ai.embed(bank.map((t) => `${t.name}. ${t.module ?? ""}`)); await saveVectors("Topic", bank.map((t, i) => ({ id: t.id, vector: v[i] }))); }
  }
  return { uni, semester, subjects: c.subjects.length };
}
