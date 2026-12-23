/** Source connectors. Each one lists items and fetches bytes; `runImport` handles retries, hashing, dedupe, logs and resume. */
import { parse as parseCsv } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { lstat, readdir, readFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import yauzl from "yauzl";
import type { ExamType, ResourceCategory } from "@muj/database";
import type { AuthUser } from "../lib/auth.ts";
import { cfg, importDir } from "../config.ts";
import { ai, type Classified, type ClassifySubject } from "../lib/ai.ts";
import { db } from "../lib/db.ts";
import { HttpError } from "../lib/errors.ts";
import { assertNoDemo, ingest, sniff, type UploadMeta } from "./uploads.ts";

/** `path` includes the folders, which often name the subject. */
export interface ImportItem { externalId: string; name: string; path?: string; url?: string; meta: Partial<UploadMeta> & { courseCode?: string }; referenceOnly?: boolean; fetch(): Promise<Buffer> }
export interface Connector { name: string; list(): Promise<ImportItem[]> }

// ───────────── metadata from file names ─────────────
export function guessMeta(name: string): ImportItem["meta"] {
  const s = name.replace(/[_\-.]+/g, " ");
  const code = s.match(/\b(?!(?:ETE|MTE|PYQ|EXAM|TERM|YEAR|UNIT|MAY|JUNE|JULY)\s?\d)([A-Z]{3})\s?(\d{4})\b/i); // MUJ codes are three letters and four digits; ETE_2023 is an exam
  const cat: [RegExp, ResourceCategory][] = [[/hand ?out|syllabus/i, "HANDOUT"], [/solution|scheme|answer key/i, "SOLUTION"], [/\b(mte|ete|mid ?term|end ?term|make ?up|pyqs?|(?:question|previous year|past) papers?|previous years?|summer)\b/i, "PYQ"], [/assign?ment/i, "ASSIGNMENT"], [/tutorial/i, "TUTORIAL"], [/\blab\b/i, "LAB_MANUAL"], [/formula/i, "FORMULA_SHEET"], [/lecture|\blec\b|slides|\bppts?\b|\bunit\b|\bmodule\b/i, /\.pptx?$/i.test(name) ? "LECTURE_PPT" : "LECTURE_PDF"], [/notes/i, "FACULTY_NOTES"]];
  const ex: [RegExp, ExamType][] = [[/make ?up/i, "MAKEUP"], [/summer/i, "SUMMER"], [/\bmte\b|mid ?term/i, "MTE"], [/\bete\b|end ?term/i, "ETE"]];
  const y = name.match(/(20\d\d)\s*[-–_]\s*(?:20)?(\d\d)(?!\d)/);
  return { courseCode: code ? (code[1] + code[2]).toUpperCase() : undefined, category: cat.find(([r]) => r.test(s))?.[1] ?? (/\.pptx?$/i.test(name) ? "LECTURE_PPT" : undefined), examType: ex.find(([r]) => r.test(s))?.[1],
    academicYear: y && (Number(y[1]) + 1) % 100 === Number(y[2]) ? `${y[1]}-${y[2]}` : undefined };
}

// ───────────── ZIP ─────────────
const ZIP = { entries: 500, total: 1024 ** 3, ratio: 200 };
export function zipConnector(data: Buffer): Connector {
  return { name: "zip", list: () => new Promise((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(new HttpError(422, "BAD_ARCHIVE", `Unreadable ZIP: ${err.message}`));
      const items: ImportItem[] = []; let total = 0, n = 0;
      const fail = (m: string) => { zip.close(); reject(new HttpError(422, "UNSAFE_ARCHIVE", m)); };
      zip.on("error", (e) => reject(new HttpError(422, "UNSAFE_ARCHIVE", e.message))); // yauzl rejects ../ and absolute names
      zip.on("entry", (e: yauzl.Entry) => {
        if (++n > ZIP.entries) return fail(`Archives may contain at most ${ZIP.entries} files`);
        total += e.uncompressedSize;
        if (total > ZIP.total) return fail("The archive expands to more than 1 GB");
        if (e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > ZIP.ratio && e.uncompressedSize > 10e6) return fail(`"${e.fileName}" has a suspicious compression ratio`);
        const symlink = ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
        const base = path.basename(e.fileName);
        if (!e.fileName.endsWith("/") && !symlink && !base.startsWith(".") && !e.fileName.startsWith("__MACOSX")) {
          const fromPath = guessMeta(path.dirname(e.fileName)), fromName = guessMeta(base);
          items.push({ externalId: e.fileName, name: base, path: e.fileName, meta: { ...fromPath, ...Object.fromEntries(Object.entries(fromName).filter(([, v]) => v !== undefined)) },
            fetch: () => new Promise((ok, no) => zip.openReadStream(e, (er, st) => { if (er) return no(er); const c: Buffer[] = []; let s = 0; st.on("data", (d) => { s += d.length; if (s > cfg.MAX_UPLOAD_MB * 1048576) st.destroy(new HttpError(422, "TOO_LARGE", "File is too large")); else c.push(d); }).on("end", () => ok(Buffer.concat(c))).on("error", no); })) });
        }
        zip.readEntry();
      });
      zip.on("end", () => resolve(items));
      zip.readEntry();
    });
  }) };
}

// ───────────── local folder ─────────────
const DOC = /\.(pdf|pptx?|docx?|png|jpe?g)$/i, LIMIT = 5000;
export interface FolderFile { rel: string; abs: string; size: number; mtime: number }
/** Documents and ZIP files below a folder. Links, hidden files, Office lock files and unfinished downloads are skipped. */
export async function scanFolder(root: string): Promise<FolderFile[]> {
  const out: FolderFile[] = [], queue = [""];
  while (queue.length) {
    const dir = queue.shift()!, entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch((e) => { if (dir) return []; throw new HttpError(422, "NO_FOLDER", e.code === "EACCES" || e.code === "EPERM" ? `The app may not read ${root}` : `The folder ${root} does not exist`); });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".") || e.name.startsWith("~$") || e.name === "__MACOSX") continue;
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) queue.push(rel);
      else if (e.isFile() && (DOC.test(e.name) || /\.zip$/i.test(e.name))) { const abs = path.join(root, rel), st = await lstat(abs); out.push({ rel: rel.split(path.sep).join("/"), abs, size: st.size, mtime: st.mtimeMs }); if (out.length > LIMIT) throw new HttpError(422, "TOO_MANY", `The folder holds more than ${LIMIT} files. Import subfolders instead.`); }
    }
  }
  return out;
}
/** A folder on this computer. Google Drive downloads and Takeout exports arrive as ZIP files, so those are opened in place. */
export function folderConnector(root: string): Connector {
  return { name: "folder", async list() {
    const items: ImportItem[] = [];
    for (const f of await scanFolder(root)) {
      const near = { ...guessMeta(path.dirname(f.rel)), ...Object.fromEntries(Object.entries(guessMeta(path.basename(f.rel))).filter(([, v]) => v !== undefined)) };
      if (!/\.zip$/i.test(f.rel)) { items.push({ externalId: f.rel, name: path.basename(f.rel), path: f.rel, meta: near, fetch: async () => { if (f.size > cfg.MAX_UPLOAD_MB * 1048576) throw new HttpError(422, "TOO_LARGE", `The file is larger than ${cfg.MAX_UPLOAD_MB} MB`); return readFile(f.abs); } }); continue; }
      if (f.size > ZIP.total) { items.push({ externalId: f.rel, name: path.basename(f.rel), path: f.rel, meta: {}, fetch: async () => { throw new HttpError(422, "TOO_LARGE", "The archive is larger than 1 GB. Unpack it into the folder instead."); } }); continue; }
      try { for (const i of await zipConnector(await readFile(f.abs)).list()) items.push({ ...i, externalId: `${f.rel}!${i.externalId}`, path: `${f.rel.replace(/\.zip$/i, "")}/${i.path}` }); }
      catch (e: any) { items.push({ externalId: f.rel, name: path.basename(f.rel), path: f.rel, meta: {}, fetch: async () => { throw e; } }); }
    }
    return items;
  } };
}

// ───────────── CSV / JSON manifest ─────────────
export function manifestConnector(text: string, format: "csv" | "json"): Connector {
  return { name: "manifest", async list() {
    let rows: Record<string, any>[];
    try { rows = format === "json" ? JSON.parse(text) : parseCsv(text, { columns: true, skip_empty_lines: true, trim: true, bom: true }); if (!Array.isArray(rows)) throw new Error("expected a list of rows"); }
    catch (e: any) { throw new HttpError(422, "BAD_MANIFEST", `The manifest could not be read: ${e.message}`); }
    return rows.map((r, i) => {
      const name = String(r.filename || r.title || (r.url ? path.basename(new URL(r.url).pathname) : `row ${i + 1}`)), g = guessMeta(name);
      return { externalId: String(r.id || r.url || `row-${i + 1}`), name, url: r.url || undefined, referenceOnly: String(r.authorised ?? r.authorized ?? "").toLowerCase() !== "yes",
        meta: { courseCode: r.courseCode || g.courseCode, category: r.category || g.category, examType: r.examType || g.examType, academicYear: r.academicYear || g.academicYear, title: r.title || undefined, facultyName: r.faculty || undefined, source: { connector: "manifest", url: r.url || undefined, externalId: String(r.id || r.url || i), attribution: r.attribution || undefined } },
        fetch: () => safeFetch(String(r.url)) };
    });
  } };
}

// ───────────── Google Drive shared folder ─────────────
const G = "https://www.googleapis.com/drive/v3/files";
/** Folders shared as "anyone with the link", read through the official Drive API with an API key. Files keep their Drive id, so a later run only fetches changes. */
export function driveConnector(folder: string, key = cfg.GOOGLE_DRIVE_API_KEY, get: typeof fetch = fetch): Connector {
  const id = folder.match(/folders\/([\w-]{10,})/)?.[1] ?? folder.match(/^[\w-]{10,}$/)?.[0];
  if (!id) throw new HttpError(422, "BAD_URL", "This is not a Google Drive folder link");
  if (!key) throw new HttpError(503, "NOT_CONFIGURED", "Set GOOGLE_DRIVE_API_KEY in .env to use Google Drive import");
  const call = async (url: string) => { const r = await get(url, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw r.status >= 500 || r.status === 429 ? new Error(`Google Drive answered ${r.status}`) : new HttpError(422, "NOT_ACCESSIBLE", r.status === 404 ? "The folder does not exist or is not shared with everyone who has the link" : `Google Drive answered ${r.status}. Check the API key and the sharing settings.`); return r; };
  return { name: "google-drive", async list() {
    const items: ImportItem[] = [], queue = [{ id, path: "", depth: 0 }];
    while (queue.length) {
      const f = queue.shift()!; let token = "";
      do {
        const u = new URLSearchParams({ q: `'${f.id}' in parents and trashed = false`, fields: "nextPageToken,files(id,name,mimeType,size,md5Checksum,capabilities/canDownload)", pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(token ? { pageToken: token } : {}) });
        const j = (await (await withRetry(() => call(`${G}?${u}`))).value.json()) as any;
        for (const x of j.files ?? []) {
          if (x.mimeType === "application/vnd.google-apps.folder") { if (f.depth < 6) queue.push({ id: x.id, path: `${f.path}/${x.name}`, depth: f.depth + 1 }); continue; }
          const doc = /google-apps\.(document|presentation)$/.test(x.mimeType); if (/google-apps/.test(x.mimeType) && !doc) continue;
          const g = Object.fromEntries(Object.entries(guessMeta(x.name)).filter(([, v]) => v !== undefined));
          items.push({ externalId: x.id, name: doc ? `${x.name}.pdf` : x.name, path: `${f.path}/${x.name}`, url: `https://drive.google.com/file/d/${x.id}/view`, referenceOnly: x.capabilities?.canDownload === false, meta: { ...guessMeta(f.path), ...g },
            fetch: async () => { if (Number(x.size) > cfg.MAX_UPLOAD_MB * 1048576) throw new HttpError(422, "TOO_LARGE", "File is too large"); return Buffer.from(await (await call(doc ? `${G}/${x.id}/export?mimeType=application/pdf` : `${G}/${x.id}?alt=media&supportsAllDrives=true`)).arrayBuffer()); } });
          if (items.length > 2000) throw new HttpError(422, "TOO_MANY", "The folder holds more than 2000 files. Import subfolders instead.");
        }
        token = j.nextPageToken ?? "";
      } while (token);
    }
    return items;
  } };
}

// ───────────── safe outbound fetch (SSRF protection) ─────────────
export function isPrivateAddress(ip: string) {
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (isIP(ip) === 6) return /^(::1?$|f[cd]|fe[89ab]|ff|64:ff9b|2001:db8)/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19));
}
const robots = new Map<string, string>();
/** Honour Disallow rules for `*`. Longest matching rule wins, as in RFC 9309. */
export function robotsAllows(txt: string, pathname: string) {
  let applies = false, last = "", best = { len: -1, allow: true };
  for (const raw of txt.split("\n")) {
    const m = raw.replace(/#.*/, "").trim().match(/^([\w-]+)\s*:\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { applies = last === "user-agent" ? applies || v === "*" : v === "*"; }
    else if (applies && (k === "disallow" || k === "allow") && v) {
      const rx = new RegExp("^" + v.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"));
      if (rx.test(pathname) && v.length > best.len) best = { len: v.length, allow: k === "allow" };
    }
    last = k;
  }
  return best.allow;
}
export async function safeFetch(url: string, hops = 0, checkRobots = true): Promise<Buffer> {
  let u: URL; try { u = new URL(url); } catch { throw new HttpError(422, "BAD_URL", `Not a valid link: ${url}`); }
  if (u.protocol !== "https:" || u.username || (u.port && u.port !== "443")) throw new HttpError(422, "BAD_URL", "Only plain https links are allowed");
  const s = await db.setting.findUnique({ where: { key: "allowedImportHosts" } }), hosts = (s?.value as string[]) ?? [];
  if (!hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))) throw new HttpError(422, "HOST_NOT_AUTHORISED", `${u.hostname} is not on the list of authorised sources (Admin, Scoring)`);
  const addrs = isIP(u.hostname.replace(/[[\]]/g, "")) ? [{ address: u.hostname.replace(/[[\]]/g, "") }] : await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new HttpError(422, "BAD_URL", "This link points to a private network address");
  if (checkRobots) {
    if (!robots.has(u.origin)) robots.set(u.origin, await safeFetch(u.origin + "/robots.txt", 0, false).then((b) => b.toString("utf8"), () => ""));
    if (!robotsAllows(robots.get(u.origin)!, u.pathname)) throw new HttpError(422, "ROBOTS_DISALLOWED", "The site's robots.txt does not allow automated download of this link");
  }
  const r = await fetch(u, { redirect: "manual", headers: { "user-agent": "MUJ-Intelligence-Importer/0.1" }, signal: AbortSignal.timeout(60_000) });
  if (r.status >= 300 && r.status < 400) { if (hops >= 4) throw new HttpError(422, "BAD_URL", "Too many redirects"); return safeFetch(new URL(r.headers.get("location") ?? "", u).href, hops + 1, checkRobots); }
  if (r.status === 401 || r.status === 403 || r.status === 404) throw new HttpError(422, "NOT_ACCESSIBLE", `The source answered ${r.status}`);
  if (!r.ok) throw new Error(`The source answered ${r.status}`);
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of r.body as any) { n += c.length; if (n > cfg.MAX_UPLOAD_MB * 1048576) throw new HttpError(422, "TOO_LARGE", "File is too large"); chunks.push(Buffer.from(c)); }
  return Buffer.concat(chunks);
}

// ───────────── runner ─────────────
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function withRetry<T>(fn: () => Promise<T>, tries = 4, base = 1000): Promise<{ value: T; attempts: number }> {
  for (let i = 1; ; i++) {
    try { return { value: await fn(), attempts: i }; }
    catch (e) { if (i >= tries || (e instanceof HttpError && e.status < 500)) throw Object.assign(e as object, { attempts: i }); await sleep(base * 2 ** (i - 1)); }
  }
}

/** Resumable: a repeated run skips items whose bytes did not change and updates those that did. */
export interface ImportOpts { visibility: "PUBLIC" | "PENDING"; defaults?: Partial<UploadMeta>; universityId: string; delayMs?: number }
export const runImport = async (user: AuthUser, c: Connector, opts: ImportOpts) => (await startImport(user, c, opts)).done;
/** Listing happens first, so a bad archive or link is reported at once; the files then load in the background. */
export async function startImport(user: AuthUser, c: Connector, opts: ImportOpts) {
  await assertNoDemo();
  const items = await c.list();
  const run = await db.importRun.create({ data: { connector: c.name, userId: user.id, config: { items: items.length, ...opts.defaults } as object } });
  return { run, done: execute(user, c, opts, items, run) };
}
/** The Semester 4 catalogue in the form the classifier needs. */
export async function classifySubjects(universityId: string): Promise<ClassifySubject[]> {
  const s = await db.subject.findMany({ where: { universityId }, include: { topics: { where: { status: { not: "REJECTED" } }, include: { aliases: true } } }, orderBy: { order: "asc" } });
  return s.map((x) => ({ id: x.id, code: x.code, name: x.name, kind: x.kind, previousCodes: x.previousCodes, topics: x.topics.map((t) => ({ id: t.id, name: t.name, aliases: t.aliases.map((a) => a.alias) })) }));
}
export interface Decision { subjectId?: string; meta: Partial<UploadMeta>; problem?: string; note?: string }
/** What the person said wins, then the file name, then the document itself. Contradictions and gaps are returned as a problem, never guessed. */
export function decide(it: ImportItem, c: Classified, subjects: ClassifySubject[], defaults: Partial<UploadMeta> = {}): Decision {
  const { courseCode: code, ...named } = it.meta, coded = code ? subjects.find((s) => s.code === code || s.previousCodes.includes(code)) : undefined, name = (id?: string | null) => subjects.find((s) => s.id === id)?.name;
  const subjectId = defaults.subjectId ?? (c.conflict ? undefined : c.subjectId ?? coded?.id), category = (named.category ?? c.category ?? defaults.category ?? undefined) as ResourceCategory | undefined;
  const meta: Partial<UploadMeta> = { ...named, category, examType: named.examType ?? (c.examType as ExamType | null), academicYear: named.academicYear ?? c.academicYear };
  if (!subjectId) return { meta, problem: c.conflict ? `Not imported: ${c.conflict}. Correct the file name, or move the file into a folder named after the right subject.` : code || c.foreignCode ? `${code ?? c.foreignCode} is not in the Semester 4 catalogue, so it was not imported` : "The subject could not be determined. Put the file in a folder named after the subject, for example \"Operating Systems\"." };
  if (!category) return { subjectId, meta, problem: `Subject: ${name(subjectId)}. The type of document could not be determined. Put it in a folder named PYQ, Assignment, Tutorial, Lecture or Handout.` };
  const ev = [!defaults.subjectId && c.subjectEvidence && `${name(subjectId)}: ${c.subjectEvidence}`, !named.category && c.category && `type: ${c.categoryEvidence}`].filter(Boolean);
  return { subjectId, meta, note: ev.length ? `Identified by ${ev.join("; ")}` : undefined };
}
const NONE: Classified = { subjectId: null, subjectEvidence: "", conflict: null, foreignCode: null, category: null, categoryEvidence: "", examType: null, academicYear: null, ocr: false };
/** Course handouts go first: they set the topics that everything after them is matched to. */
const FIRST: Record<string, number> = { HANDOUT: 0, PYQ: 1 };

async function execute(user: AuthUser, c: Connector, opts: ImportOpts, items: ImportItem[], run: { id: string }) {
  const log = (item: string, outcome: string, detail?: string, resourceId?: string, attempts = 1) => db.importLog.create({ data: { runId: run.id, item, outcome, detail, resourceId, attempts } });
  const subjects = await classifySubjects(opts.universityId); let transient = false;
  for (const it of [...items].sort((a, b) => (FIRST[a.meta.category ?? ""] ?? 2) - (FIRST[b.meta.category ?? ""] ?? 2))) {
    try {
      if (it.referenceOnly) { await log(it.name, "REFERENCE_ONLY", `Not marked as authorised, so only the link was recorded: ${it.url ?? "no link"}`); continue; }
      const { value: data, attempts } = await withRetry(it.fetch), ext = sniff(data, it.name);
      if (ext === "zip") throw new HttpError(422, "NESTED_ARCHIVE", "This is an archive inside an archive. Unpack it first.");
      const seen = await db.resourceSource.findFirst({ where: { connector: c.name, externalId: it.externalId, resource: { currentVersion: { contentHash: createHash("sha256").update(data).digest("hex") } } } });
      if (seen) { await log(it.name, "UNCHANGED", "Already imported", seen.resourceId, attempts); continue; }
      const cls = await withRetry(() => ai.classify(data, ext, it.path ?? it.name, subjects)).then((r) => r.value, (e) => { if (e instanceof HttpError && e.status === 422 && it.meta.courseCode) return { ...NONE }; throw e; }); // unreadable, but clearly named: processing will report the reason
      const d = decide(it, cls, subjects, opts.defaults);
      if (d.problem || !d.subjectId) { await log(it.name, "FAILED", d.problem, undefined, attempts); continue; }
      const known = await db.resourceSource.findFirst({ where: { connector: c.name, externalId: it.externalId, resource: { subjectId: d.subjectId } } });
      const r = await ingest(user, it.name, data, { ...opts.defaults, ...d.meta, subjectId: d.subjectId, category: d.meta.category!, visibility: opts.visibility, source: { connector: c.name, externalId: it.externalId, url: it.url, ...d.meta.source }, replaceResourceId: known?.resourceId });
      const missing = d.meta.category === "PYQ" ? [!d.meta.examType && "exam type", !d.meta.academicYear && "academic year"].filter(Boolean) : [];
      await log(it.name, r.outcome, [r.message, d.note, missing.length ? `Not found: ${missing.join(", ")}. Add it under Admin, Documents` : ""].filter(Boolean).join(". "), r.resourceId, attempts);
      if (it.url) await sleep(opts.delayMs ?? (c.name === "google-drive" ? 200 : 1500)); // be polite to remote sources
    } catch (e: any) { if (!(e instanceof HttpError) || e.status >= 500) transient = true; await log(it.name, "FAILED", e.message, undefined, e.attempts ?? 1); }
  }
  const done = await db.importRun.update({ where: { id: run.id }, data: { status: "DONE", finishedAt: new Date() }, include: { logs: { orderBy: { createdAt: "asc" } } } });
  return { ...done, transient };
}

// ───────────── watched folder ─────────────
export interface Watch { userId: string; signature: string; lastRun: string }
export const folderWatch = async () => ((await db.setting.findUnique({ where: { key: "folderWatch" } }))?.value as Watch | undefined) ?? null;
export const setFolderWatch = (value: Watch | null) => (value ? db.setting.upsert({ where: { key: "folderWatch" }, create: { key: "folderWatch", value: value as object }, update: { value: value as object } }) : db.setting.deleteMany({ where: { key: "folderWatch" } }));
let watching = false;
/** Called every minute. Imports only when something changed, and only once the newest file has stopped growing. */
export async function runFolderWatch(root = importDir, settleMs = 10_000) {
  const w = await folderWatch(); if (!w || watching) return null;
  const files = await scanFolder(root), signature = createHash("sha256").update(JSON.stringify(files.map((f) => [f.rel, f.size, f.mtime]))).digest("hex");
  if (signature === w.signature || files.some((f) => Math.abs(Date.now() - f.mtime) < settleMs) /* a wrong date far in the future must not block the folder */) return null;
  const user = await db.user.findUnique({ where: { id: w.userId } }); if (user?.role !== "ADMIN") return null;
  if (await db.importRun.count({ where: { connector: "folder", status: "RUNNING" } })) return null;
  watching = true;
  try {
    const r = await runImport(user, folderConnector(root), { visibility: "PUBLIC", universityId: (await db.university.findFirstOrThrow()).id });
    // If a service was down, leave the signature alone so the next check tries again.
    await setFolderWatch({ ...w, signature: r.transient ? "" : signature, lastRun: new Date().toISOString() }); return r;
  } finally { watching = false; }
}

/** Runs every few minutes from the server; starts Drive folders whose interval has passed. */
export async function runDueSyncs() {
  const s = await db.setting.findUnique({ where: { key: "driveSync" } }), list = (s?.value as any[]) ?? [];
  for (const x of list) {
    if (Date.now() - +new Date(x.lastRun) < x.everyHours * 36e5) continue;
    x.lastRun = new Date().toISOString(); await db.setting.update({ where: { key: "driveSync" }, data: { value: list } });
    const user = await db.user.findUnique({ where: { id: x.userId } }); if (user?.role !== "ADMIN") continue;
    try { await runImport(user, driveConnector(x.folder), { visibility: x.visibility, defaults: { subjectId: x.subjectId, category: x.category }, universityId: (await db.university.findFirstOrThrow()).id }); }
    catch (e: any) { const r = await db.importRun.create({ data: { connector: "google-drive", userId: user.id, status: "FAILED", finishedAt: new Date() } }); await db.importLog.create({ data: { runId: r.id, item: x.folder, outcome: "FAILED", detail: e.message } }); }
  }
}
