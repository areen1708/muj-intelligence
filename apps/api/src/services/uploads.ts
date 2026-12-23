import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ExamType, ResourceCategory, Visibility } from "@muj/database";
import { atLeast, type AuthUser } from "../lib/auth.ts";
import { cfg } from "../config.ts";
import { audit, db } from "../lib/db.ts";
import { bad, forbidden, HttpError, notFound } from "../lib/errors.ts";
import { storage } from "../lib/storage.ts";
import { enqueue } from "./jobs.ts";

const run = promisify(execFile);
export const MIME: Record<string, string> = { pdf: "application/pdf", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ppt: "application/vnd.ms-powerpoint", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword", png: "image/png", jpg: "image/jpeg" };

/** Decide the type from file content; the extension only disambiguates containers (docx vs pptx). */
export function sniff(b: Buffer, filename: string): string {
  const ext = path.extname(filename).slice(1).toLowerCase().replace("jpeg", "jpg");
  if (b.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    if (b.includes("ppt/presentation.xml")) return "pptx";
    if (b.includes("word/document.xml")) return "docx";
    if (ext === "zip") return "zip";
  }
  if (b.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])) && (ext === "ppt" || ext === "doc")) return ext;
  throw new HttpError(422, "UNSUPPORTED_FILE", `"${filename}" is not a supported document. Use PDF, PPT, PPTX, DOC, DOCX, PNG or JPG.`);
}

async function scan(data: Buffer) {
  if (!cfg.CLAMSCAN_PATH) return;
  const f = path.join(tmpdir(), `scan-${randomUUID()}`);
  await writeFile(f, data, { mode: 0o600 });
  try { await run(cfg.CLAMSCAN_PATH, ["--no-summary", f], { timeout: 120_000 }); }
  catch (e: any) { throw new HttpError(422, "MALWARE_CHECK_FAILED", e?.code === 1 ? "This file was flagged by the malware scanner" : "The malware scanner could not check this file, so it was rejected"); }
  finally { await unlink(f).catch(() => {}); }
}

export interface UploadMeta {
  subjectId: string; category: ResourceCategory; title?: string; examType?: ExamType | null; academicYear?: string | null; facultyName?: string | null; curriculumVersionId?: string | null;
  visibility?: Visibility; isDemo?: boolean; source?: { connector: string; url?: string; externalId?: string; attribution?: string }; replaceResourceId?: string;
}
/** Synthetic demo papers must never share statistics with real ones. */
export async function assertNoDemo() { if (await db.resource.count({ where: { isDemo: true } })) throw new HttpError(409, "DEMO_DATA", "Remove the demo data first (Admin, Import). Demo and real papers must not be mixed."); }
export type UploadResult = { outcome: "IMPORTED" | "UPDATED" | "DUPLICATE" | "UNCHANGED"; resourceId: string; versionId?: string; message: string };

export async function ingest(user: AuthUser, filename: string, data: Buffer, meta: UploadMeta): Promise<UploadResult> {
  if (!data.length) throw new HttpError(422, "EMPTY_FILE", `"${filename}" is empty`);
  if (data.length > cfg.MAX_UPLOAD_MB * 1024 * 1024) throw new HttpError(413, "TOO_LARGE", `Files can be at most ${cfg.MAX_UPLOAD_MB} MB`);
  const fileType = sniff(data, filename);
  if (fileType === "zip") throw bad("ZIP archives are imported from the admin Import page");
  const subject = await db.subject.findUnique({ where: { id: meta.subjectId } });
  if (!subject) throw notFound("Subject");
  // Students always upload privately. Contributors may propose; reviewers and admins may publish directly.
  let visibility: Visibility = meta.visibility ?? "PRIVATE";
  if (visibility === "PUBLIC" && !atLeast(user, "REVIEWER")) visibility = "PENDING";
  if (visibility === "PENDING" && !atLeast(user, "CONTRIBUTOR")) throw forbidden("Upload the file privately first, then submit it for review");

  if (visibility !== "PRIVATE" && !meta.isDemo) await assertNoDemo();
  if (meta.isDemo && (await db.resource.count({ where: { isDemo: false, visibility: { not: "PRIVATE" } } }))) throw new HttpError(409, "REAL_DATA", "Real documents are already loaded, so demo data was not added");

  const contentHash = createHash("sha256").update(data).digest("hex");
  // Compare only with files this user may know about, so an upload cannot reveal somebody else's private file.
  const same = await db.resourceVersion.findFirst({ where: { contentHash, currentOf: { subjectId: meta.subjectId, category: meta.category, OR: [{ visibility: "PUBLIC" }, { ownerId: user.id }] } }, include: { resource: true } });
  if (same && same.resourceId !== meta.replaceResourceId && !(visibility !== "PRIVATE" && same.resource.visibility === "PRIVATE"))
    return { outcome: "DUPLICATE", resourceId: same.resourceId, message: `This exact file is already in the library as "${same.resource.title}". Nothing was added.` };
  await scan(data);

  const versionId = randomUUID(), storageKey = `versions/${versionId}/original.${fileType}`;
  let resourceId = meta.replaceResourceId, version = 1;
  if (resourceId) {
    const r = await db.resource.findUnique({ where: { id: resourceId }, include: { versions: { orderBy: { version: "desc" }, take: 1 }, currentVersion: true } });
    if (!r) throw notFound("Document");
    if (r.ownerId !== user.id && !(r.visibility !== "PRIVATE" && atLeast(user, "REVIEWER"))) throw forbidden();
    if (r.currentVersion?.contentHash === contentHash) return { outcome: "UNCHANGED", resourceId, message: "The file is identical to the current version" };
    version = (r.versions[0]?.version ?? 0) + 1;
  }
  await storage.put(storageKey, data, MIME[fileType]);
  try {
    await db.$transaction(async (tx) => {
      if (!resourceId) {
        const r = await tx.resource.create({ data: {
          subjectId: meta.subjectId, category: meta.category, title: meta.title?.trim() || path.basename(filename, path.extname(filename)).replace(/[_]+/g, " "), examType: meta.examType, academicYear: meta.academicYear, facultyName: meta.facultyName,
          curriculumVersionId: meta.curriculumVersionId, visibility, ownerId: user.id, isDemo: meta.isDemo ?? false, source: { create: meta.source ?? { connector: "manual" } } } });
        resourceId = r.id;
      }
      await tx.resourceVersion.create({ data: { id: versionId, resourceId, version, contentHash, originalFilename: path.basename(filename).slice(0, 255), fileType, sizeBytes: data.length, storageKey } });
    });
  } catch (e) { await storage.remove(storageKey); throw e; }
  await enqueue("PROCESS_DOCUMENT", { versionId, subjectId: meta.subjectId });
  await audit(user.id, version > 1 ? "resource.replace" : "resource.upload", resourceId!, { filename, version, visibility });
  return { outcome: version > 1 ? "UPDATED" : "IMPORTED", resourceId: resourceId!, versionId, message: version > 1 ? `Uploaded as version ${version}` : "Uploaded" };
}

/** Delete a document, its derived data and its stored files. */
export async function removeResource(id: string) {
  const r = await db.resource.findUnique({ where: { id }, include: { versions: true } });
  if (!r) throw notFound("Document");
  await db.resource.delete({ where: { id } });
  for (const v of r.versions) for (const k of new Set([v.storageKey, v.pdfKey])) if (k) await storage.remove(k).catch((e) => console.error("[storage] could not delete", k, e.message));
  await db.subject.update({ where: { id: r.subjectId }, data: { analyticsRevision: { increment: 1 } } });
  if (r.visibility === "PUBLIC") await enqueue("ANALYSE_SUBJECT", { subjectId: r.subjectId });
}
