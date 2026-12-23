import { createPrisma } from "@muj/database";
import { cfg } from "../config.ts";

export const db = createPrisma(cfg.DATABASE_URL);

/** pgvector columns are written with parameterised raw SQL; the table name comes from this fixed union only. */
export async function saveVectors(table: "DocumentPage" | "Question" | "Topic", rows: { id: string; vector: number[] }[]) {
  for (let i = 0; i < rows.length; i += 200) {
    const part = rows.slice(i, i + 200);
    await db.$executeRawUnsafe(
      `UPDATE "${table}" t SET embedding = v.e::vector FROM unnest($1::text[], $2::text[]) AS v(id, e) WHERE t.id = v.id`,
      part.map((r) => r.id), part.map((r) => `[${r.vector.join(",")}]`));
  }
}

export const bumpAnalytics = (subjectId: string) => db.subject.update({ where: { id: subjectId }, data: { analyticsRevision: { increment: 1 } } });

export const audit = (userId: string | null, action: string, target: string, detail: object = {}) =>
  db.auditLog.create({ data: { userId, action, target, detail: detail as object } });
