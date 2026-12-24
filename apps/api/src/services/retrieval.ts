/** Hybrid retrieval (pgvector + Postgres full text, fused by reciprocal rank). Access rules are applied inside the SQL. */
import { Prisma } from "@muj/database";
import { atLeast, type AuthUser } from "../lib/auth.ts";
import { ai } from "../lib/ai.ts";
import { db } from "../lib/db.ts";

export interface Hit { id: string; score: number; similarity: number }
const visible = (u: AuthUser) => Prisma.sql`(r.visibility = 'PUBLIC' OR r."ownerId" = ${u.id} ${atLeast(u, "REVIEWER") ? Prisma.sql`OR r.visibility = 'PENDING'` : Prisma.empty})`;
const scope = (subjectId?: string, resourceId?: string) => Prisma.sql`${subjectId ? Prisma.sql`AND r."subjectId" = ${subjectId}` : Prisma.empty} ${resourceId ? Prisma.sql`AND r.id = ${resourceId}` : Prisma.empty}`;

export function fuse(lists: { id: string }[][], k = 60) {
  const s = new Map<string, number>();
  for (const l of lists) l.forEach((x, i) => s.set(x.id, (s.get(x.id) ?? 0) + 1 / (k + i + 1)));
  return [...s].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}
/** OR-query so long natural-language questions still match; ranking sorts out relevance. */
const tsq = (q: string) => { const w = [...new Set(q.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])].slice(0, 24); return w.length ? w.join(" | ") : null; };
export async function embedQuery(q: string) { try { return `[${(await ai.embed([q]))[0].join(",")}]`; } catch (e: any) { console.error(`[search] embeddings unavailable, using text search only: ${e.message}`); return null; } } // text search still works without the model

export async function searchPages(u: AuthUser, q: string, o: { subjectId?: string; resourceId?: string; limit?: number; vector?: string | null }): Promise<Hit[]> {
  const v = o.vector !== undefined ? o.vector : await embedQuery(q), t = tsq(q), base = Prisma.sql`FROM "DocumentPage" p JOIN "Resource" r ON r."currentVersionId" = p."versionId" WHERE ${visible(u)} ${scope(o.subjectId, o.resourceId)}`;
  const [sem, txt] = await Promise.all([
    v ? db.$queryRaw<{ id: string; sim: number }[]>`SELECT p.id, 1 - (p.embedding <=> ${v}::vector) AS sim ${base} AND p.embedding IS NOT NULL ORDER BY p.embedding <=> ${v}::vector LIMIT 30` : [],
    t ? db.$queryRaw<{ id: string }[]>`SELECT p.id ${base} AND to_tsvector('english', coalesce(p.title,'') || ' ' || p.text) @@ to_tsquery('english', ${t}) ORDER BY ts_rank_cd(to_tsvector('english', coalesce(p.title,'') || ' ' || p.text), to_tsquery('english', ${t}), 1) DESC LIMIT 30` : [],
  ]);
  const sim = new Map(sem.map((s) => [s.id, Number(s.sim)]));
  return fuse([sem, txt]).slice(0, o.limit ?? 12).map((h) => ({ ...h, similarity: sim.get(h.id) ?? 0 }));
}

export interface QuestionFilter { subjectId?: string; marks?: number; numerical?: boolean; year?: string; years?: string[]; source?: string; examType?: string }
export async function searchQuestions(u: AuthUser, q: string, f: QuestionFilter & { limit?: number; vector?: string | null }): Promise<Hit[]> {
  const v = f.vector !== undefined ? f.vector : await embedQuery(q), t = tsq(q);
  const base = Prisma.sql`FROM "Question" q JOIN "Resource" r ON r.id = q."resourceId" LEFT JOIN "Examination" e ON e.id = q."examinationId" WHERE ${visible(u)} ${scope(f.subjectId)} AND q."reviewStatus" <> 'REJECTED' AND e."duplicateOfId" IS NULL
    ${f.marks ? Prisma.sql`AND q.marks = ${f.marks}` : Prisma.empty} ${f.numerical ? Prisma.sql`AND q."isNumerical"` : Prisma.empty} ${f.years?.length ? Prisma.sql`AND e."academicYear" LIKE ANY(${f.years.map((y) => `%${y}%`)})` : Prisma.empty}
    ${f.source ? Prisma.sql`AND q.source = ${f.source}::"QuestionSource"` : Prisma.empty} ${f.examType ? Prisma.sql`AND e."examType" = ${f.examType}::"ExamType"` : Prisma.empty}`;
  const doc = Prisma.sql`to_tsvector('english', coalesce(q.context,'') || ' ' || q.text)`;
  const [sem, txt] = await Promise.all([
    v ? db.$queryRaw<{ id: string; sim: number }[]>`SELECT q.id, 1 - (q.embedding <=> ${v}::vector) AS sim ${base} AND q.embedding IS NOT NULL ORDER BY q.embedding <=> ${v}::vector LIMIT 40` : [],
    t ? db.$queryRaw<{ id: string }[]>`SELECT q.id ${base} AND ${doc} @@ to_tsquery('english', ${t}) ORDER BY ts_rank_cd(${doc}, to_tsquery('english', ${t}), 1) DESC LIMIT 40` : [],
  ]);
  const sim = new Map(sem.map((s) => [s.id, Number(s.sim)]));
  return fuse([sem, txt]).slice(0, f.limit ?? 15).map((h) => ({ ...h, similarity: sim.get(h.id) ?? 0 }));
}

/** Typo-tolerant topic lookup on names and aliases. */
export const searchTopics = (q: string, subjectId?: string, limit = 8) => db.$queryRaw<{ id: string; name: string; subjectId: string; code: string; sim: number }[]>`
  SELECT t.id, t.name, t."subjectId", s.code, max(greatest(word_similarity(${q.toLowerCase()}, lower(t.name)), similarity(${q.toLowerCase()}, lower(t.name)), coalesce(similarity(${q.toLowerCase()}, lower(a.alias)), 0), coalesce(word_similarity(lower(a.alias), ${q.toLowerCase()}) * .95, 0))) AS sim
  FROM "Topic" t JOIN "Subject" s ON s.id = t."subjectId" LEFT JOIN "TopicAlias" a ON a."topicId" = t.id
  WHERE t.status <> 'REJECTED' ${subjectId ? Prisma.sql`AND t."subjectId" = ${subjectId}` : Prisma.empty}
  GROUP BY t.id, s.code HAVING max(greatest(word_similarity(${q.toLowerCase()}, lower(t.name)), similarity(${q.toLowerCase()}, lower(t.name)), coalesce(similarity(${q.toLowerCase()}, lower(a.alias)), 0), coalesce(word_similarity(lower(a.alias), ${q.toLowerCase()}) * .95, 0))) > .42
  ORDER BY (lower(t.name) = ${q.toLowerCase().trim()}) DESC, sim DESC, length(t.name) LIMIT ${limit}`;

/** Pull structured filters out of a free-text query: "Booth algorithm 10 marks", "repeated in 2024 and 2025", "MAS2001 numericals". */
export function parseQuery(q: string) {
  let rest = q; const f: QuestionFilter & { code?: string; repeated?: boolean } = {};
  const take = (rx: RegExp, fn: (m: RegExpMatchArray) => void) => { const m = rest.match(rx); if (m) { fn(m); rest = rest.replace(rx, " "); } };
  take(/\b(\d{1,2})\s*-?\s*marks?\b/i, (m) => { f.marks = Number(m[1]); });
  const years = [...rest.matchAll(/\b(20\d\d)(?:\s*-\s*\d\d)?\b/g)].map((m) => m[1]); if (years.length) { f.years = years; rest = rest.replace(/\b20\d\d(?:\s*-\s*\d\d)?\b/g, " ").replace(/\b(in|and|from)\b\s*(?=\s|$)/gi, " "); }
  take(/\b(mte|ete|make-?up|summer)\b/i, (m) => { f.examType = m[1].toUpperCase().replace("-", ""); });
  take(/\bnumericals?\b/i, () => { f.numerical = true; });
  take(/\bassignments?\b/i, () => { f.source = "ASSIGNMENT"; }); take(/\btutorials?\b/i, () => { f.source = "TUTORIAL"; });
  take(/\b(pyqs?|previous (year )?questions?|past papers?)\b/i, () => { f.source = "EXAM"; });
  take(/\brepeated\b/i, () => { f.repeated = true; });
  take(/\b([A-Z]{2,4}\d{4})\b/i, (m) => { f.code = m[1].toUpperCase(); });
  take(/\b(os|daa|cn|ai|trw)\b/i, (m) => { f.code = ({ os: "CSC2201", daa: "CSC2202", cn: "CSC2203", ai: "CSC2204", trw: "LLC2211" } as Record<string, string>)[m[1].toLowerCase()]; });
  return { filter: f, text: rest.replace(/\b(all|questions?|related|to|important)\b/gi, " ").replace(/\s+/g, " ").trim() };
}
