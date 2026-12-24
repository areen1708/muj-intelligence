/** Source connectors. Each one lists items and fetches bytes; `runImport` handles retries, hashing, dedupe, logs and resume. */
import { parse as parseCsv } from "csv-parse/sync";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import path from "node:path";
import yauzl from "yauzl";
import type { ExamType, ResourceCategory } from "@muj/database";
import type { AuthUser } from "../lib/auth.ts";
import { cfg } from "../config.ts";
import { db } from "../lib/db.ts";
import { HttpError } from "../lib/errors.ts";
import { ingest, type UploadMeta } from "./uploads.ts";

export interface ImportItem { externalId: string; name: string; url?: string; meta: Partial<UploadMeta> & { courseCode?: string; otherCodes?: string[] }; referenceOnly?: boolean; fetch(): Promise<Buffer> }
export interface Connector { name: string; list(): Promise<ImportItem[]> }

// ───────────── metadata from file names ─────────────
/** Everyday names of the Semester 4 subjects, so "DAA/PYQ/..." works without a course code. Labs come first. Two-letter names count only in capitals. */
const NAMES: [RegExp, string][] = [
  [/\b(DAA|[Dd]esign (and|&) [Aa]nalysis of [Aa]lgorithms?)\b.*\b[Ll](ab|AB)\b/, "CSC2230"], [/\b(CN|[Cc]omputer [Nn]etworks?)\b.*\b[Ll](ab|AB)\b/, "CSC2231"], [/\b(OS|[Oo]perating [Ss]ystems?)\b.*\b[Ll](ab|AB)\b/, "CSC2232"],
  [/\bdaa\b|\bdesign (and|&) analysis of algorithms?\b/i, "CSC2202"], [/\bCN\b|\b[Cc]omputer [Nn]etworks?\b/, "CSC2203"], [/\bOS\b|\b[Oo]perating [Ss]ystems?\b/, "CSC2201"], [/\bAI\b|\b[Aa]rtificial [Ii]ntelligence\b/, "CSC2204"], [/\btrw\b|\btechnical report writing\b/i, "LLC2211"]];
const LABS = ["CSC2230", "CSC2231", "CSC2232"];
const subjectName = (s: string) => NAMES.find(([r]) => r.test(s.replace(/[_\-./]+/g, " ")))?.[1];
/** Combines folder and file name. The file name beats the folder, and a folder beats the folders around it. The code of another branch ("CCE2202") may not be
 *  in the catalogue, so the other readings are kept as fallbacks. */
export function metaOf(dir: string, base: string): ImportItem["meta"] {
  const d = guessMeta(dir), n = guessMeta(base), own = subjectName(base), lab = own && LABS.includes(own) ? own : undefined;
  const folders = dir.split(/[\\/]/).reverse().map((f) => guessMeta(f).courseCode ?? subjectName(f));
  const codes = [...new Set([n.courseCode, lab, ...folders, own].filter((c): c is string => !!c))];
  const found = { ...d, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v !== undefined)) };
  if (!found.category && /\b(theory|course (material|content)s?)\b/i.test(dir.replace(/_/g, " "))) found.category = "LECTURE_PDF";
  return { ...found, courseCode: codes[0], otherCodes: codes.slice(1) };
}
export function guessMeta(name: string): ImportItem["meta"] {
  const s = name.replace(/[_\-.]+/g, " ");
  const code = s.match(/\b(?!(?:ETE|MTE|PYQ|EXAM|TERM|YEAR|UNIT|SEM|LAB|JAN|FEB|MAR|APR|MAY|JUNE?|JULY?|AUG|SEP|OCT|NOV|DEC)\s?\d)([A-Z]{3})\s?(\d{4})\b/i); // MUJ codes are three letters and four digits; ETE_2023 is an exam
  const cat: [RegExp, ResourceCategory][] = [[/\bref(erence)?\b.*\blist\b/i, "FACULTY_NOTES"], [/hand ?out|syllabus/i, "HANDOUT"], [/solution|\bsolns?\b|scheme|answer key/i, "SOLUTION"], [/\b(mte|ete|mid ?(term|sem)|end ?(term|sem)|make ?up|pyqs?|question papers?|(previous|past) (year )?(question )?papers?|summer)\b/i, "PYQ"], [/assign?ment/i, "ASSIGNMENT"], [/tutorial|question bank|\bq ?bank\b|practi[cs]e|\bquestions\b|^problems? on\b/i, "TUTORIAL"], [/\blab\b/i, "LAB_MANUAL"], [/formula/i, "FORMULA_SHEET"], [/lecture|\blec\b|slides|\bppts?\b|\bunit\b|\bmodule\b|\bchapter\b/i, /\.pptx?$/i.test(name) ? "LECTURE_PPT" : "LECTURE_PDF"], [/notes/i, "FACULTY_NOTES"], [/^introduction\b/i, "LECTURE_PDF"],
    // "OS May 2025 - CSE2202", "OS 2026 Set 1 - ..."
    [/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* 20\d\d\b|\b20\d\d set\b|\b20\d\d\b.*\b[A-Z]{2,3} ?\d{4}\b|\bset ?([1-4]|[A-D])\b.*\b[A-Z]{2,3} ?\d{4}\b|\bundated\b/i, "PYQ"]];
  const ex: [RegExp, ExamType][] = [[/make ?up/i, "MAKEUP"], [/summer/i, "SUMMER"], [/\bmte\b|mid ?(term|sem)/i, "MTE"], [/\bete\b|end ?(term|sem)/i, "ETE"]];
  const my = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (20\d\d)\b/i), start = my && Number(my[2]) - (/jan|feb|mar|apr|may|jun/i.test(my[1]) ? 1 : 0); // sessions start in July
  const y = name.match(/(20\d\d)\s*[-–_]\s*(?:20)?(\d\d)(?!\d)/);
  return { courseCode: code ? (code[1] + code[2]).toUpperCase() : undefined, category: cat.find(([r]) => r.test(s))?.[1] ?? (/\.pptx?$/i.test(name) ? "LECTURE_PPT" : undefined), examType: ex.find(([r]) => r.test(s))?.[1],
    academicYear: y && (Number(y[1]) + 1) % 100 === Number(y[2]) ? `${y[1]}-${y[2]}` : start ? `${start}-${String((start + 1) % 100).padStart(2, "0")}` : undefined };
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
          items.push({ externalId: e.fileName, name: base, meta: metaOf(path.dirname(e.fileName), base),
            fetch: () => new Promise((ok, no) => zip.openReadStream(e, (er, st) => { if (er) return no(er); const c: Buffer[] = []; let s = 0; st.on("data", (d) => { s += d.length; if (s > cfg.MAX_UPLOAD_MB * 1048576) st.destroy(new HttpError(422, "TOO_LARGE", "File is too large")); else c.push(d); }).on("end", () => ok(Buffer.concat(c))).on("error", no); })) });
        }
        zip.readEntry();
      });
      zip.on("end", () => resolve(items));
      zip.readEntry();
    });
  }) };
}

// ───────────── CSV / JSON manifest ─────────────
export function manifestConnector(text: string, format: "csv" | "json"): Connector {
  return { name: "manifest", async list() {
    let rows: Record<string, any>[];
    try { rows = format === "json" ? JSON.parse(text) : parseCsv(text, { columns: true, skip_empty_lines: true, trim: true, bom: true }); if (!Array.isArray(rows)) throw new Error("expected a list of rows"); }
    catch (e: any) { throw new HttpError(422, "BAD_MANIFEST", `The manifest could not be read: ${e.message}`); }
    return rows.map((r, i) => {
      const name = String(r.filename || r.title || (r.url ? path.basename(new URL(r.url).pathname) : `row ${i + 1}`)), g = metaOf("", name);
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
          items.push({ externalId: x.id, name: doc ? `${x.name}.pdf` : x.name, url: `https://drive.google.com/file/d/${x.id}/view`, referenceOnly: x.capabilities?.canDownload === false, meta: metaOf(f.path, x.name),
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
  const items = await c.list();
  const run = await db.importRun.create({ data: { connector: c.name, userId: user.id, config: { items: items.length, ...opts.defaults } as object } });
  return { run, done: execute(user, c, opts, items, run) };
}
async function execute(user: AuthUser, c: Connector, opts: ImportOpts, items: ImportItem[], run: { id: string }) {
  const log = (item: string, outcome: string, detail?: string, resourceId?: string, attempts = 1) => db.importLog.create({ data: { runId: run.id, item, outcome, detail, resourceId, attempts } });
  for (const it of items) {
    try {
      const code = it.meta.courseCode; let subject: { id: string } | null = opts.defaults?.subjectId ? { id: opts.defaults.subjectId } : null;
      for (const c of [code, ...(it.meta.otherCodes ?? [])]) if (!subject && c) subject = await db.subject.findFirst({ where: { universityId: opts.universityId, OR: [{ code: c }, { previousCodes: { has: c } }] } });
      if (!subject) { await log(it.name, "FAILED", code ? `${code} is not in the Semester 4 catalogue, so it was not imported` : "No subject found. Put the file in a folder named after its subject or course code, for example DAA/PYQ or CSC2202/PYQ"); continue; }
      const category = it.meta.category ?? opts.defaults?.category;
      if (it.referenceOnly) { await log(it.name, "REFERENCE_ONLY", `Not marked as authorised, so only the link was recorded: ${it.url ?? "no link"}`); continue; }
      if (!category) { await log(it.name, "FAILED", "Resource type could not be determined. Add a category to the manifest or rename the file."); continue; }
      const { value: data, attempts } = await withRetry(it.fetch);
      const { courseCode: _c, otherCodes: _o, ...meta } = it.meta;
      const known = await db.resourceSource.findFirst({ where: { connector: c.name, externalId: it.externalId, resource: { subjectId: subject.id } } });
      const r = await ingest(user, it.name, data, { ...opts.defaults, ...meta, subjectId: subject.id, category, visibility: opts.visibility, source: { connector: c.name, externalId: it.externalId, url: it.url, ...meta.source }, replaceResourceId: known?.resourceId });
      const missing = category === "PYQ" ? [!meta.examType && "exam type", !meta.academicYear && "academic year"].filter(Boolean) : [];
      await log(it.name, r.outcome, [r.message, missing.length ? `Not in the file name: ${missing.join(", ")} (will be read from the paper)` : ""].filter(Boolean).join(". "), r.resourceId, attempts);
      if (it.url) await sleep(opts.delayMs ?? (c.name === "google-drive" ? 200 : 1500)); // be polite to remote sources
    } catch (e: any) { await log(it.name, "FAILED", e.message, undefined, e.attempts ?? 1); }
  }
  return db.importRun.update({ where: { id: run.id }, data: { status: "DONE", finishedAt: new Date() }, include: { logs: { orderBy: { createdAt: "asc" } } } });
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
