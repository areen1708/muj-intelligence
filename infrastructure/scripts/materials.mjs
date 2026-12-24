// Course material for a fresh installation: `fetch` collects the files, `import` loads them into the running app and checks the counts.
// Used by `./start.sh --materials`. Files come from MATERIALS_DIR (default ./course-materials) and, when missing there, from the GitHub Release named in course-materials.json.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openAsBlob, readdirSync, readFileSync, renameSync, statSync, createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const ROOT = path.resolve(import.meta.dirname, "../.."), M = JSON.parse(readFileSync(path.join(ROOT, "infrastructure/course-materials.json"), "utf8"));
const DIR = path.resolve(ROOT, process.env.MATERIALS_DIR || "course-materials"), BASE = (process.env.MATERIALS_URL || `http://localhost:${process.env.API_PORT || 4000}`).replace(/\/$/, ""), API = `${BASE}/api/v1`; // MATERIALS_URL: a deployed installation
const say = (s) => console.log(`[materials] ${s}`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = `https://github.com/${M.repository}/releases`;
class Stop extends Error {}

async function sha256(file) { const h = createHash("sha256"); await pipeline(createReadStream(file), h); return h.digest("hex"); }
/** GitHub renames files with spaces, and browsers add " (1)", so a large file is recognised by its exact size. */
const sizes = () => (existsSync(DIR) ? readdirSync(DIR).filter((f) => !f.startsWith(".") && !f.endsWith(".part")).map((f) => ({ file: path.join(DIR, f), bytes: statSync(path.join(DIR, f)).size })) : []);
async function zipFile(z) { for (const x of sizes()) if (x.bytes === z.bytes && (await sha256(x.file)) === z.sha256) return x.file; }
const largeFile = (l) => sizes().find((x) => x.bytes === l.bytes && path.extname(x.file).toLowerCase() === path.extname(l.name))?.file;

/** A draft release is only visible to people who can write to the repository, so their existing GitHub sign-in is used when there is one. */
function token() {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const run = (c, a, input) => { try { return execFileSync(c, a, { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }); } catch { return ""; } };
  return run("gh", ["auth", "token"]).trim() || run("git", ["credential", "fill"], "protocol=https\nhost=github.com\n\n").match(/^password=(.+)$/m)?.[1];
}
async function release() {
  const url = `${process.env.GITHUB_API_URL || "https://api.github.com"}/repos/${M.repository}/releases?per_page=100`, base = { "user-agent": "muj-intelligence-setup", accept: "application/vnd.github+json" };
  for (const auth of [undefined, token()]) {
    const headers = auth ? { ...base, authorization: `Bearer ${auth}` } : base, r = await fetch(url, { headers }).catch((e) => { say(`GitHub could not be reached: ${e.cause?.code ?? e.message}`); });
    const hit = r?.ok && (await r.json()).find((x) => x.tag_name === M.release || x.name === M.release);
    if (hit) return { headers, assets: hit.assets };
    if (!auth && r && !r.ok) say(`GitHub answered ${r.status} without a sign-in`);
  }
}
async function download(asset, headers, to) {
  say(`Downloading ${asset.name} (${Math.round(asset.size / 1048576)} MB)`);
  const r = await fetch(asset.url, { headers: { ...headers, accept: "application/octet-stream" } }); // fetch drops the sign-in when GitHub redirects to its file host
  if (!r.ok) throw new Stop(`GitHub answered ${r.status} for ${asset.name}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(`${to}.part`)); renameSync(`${to}.part`, to);
}

async function collect() {
  mkdirSync(DIR, { recursive: true });
  const zips = [], late = [];
  for (const z of M.zips) if (!(await zipFile(z))) zips.push(z);
  for (const l of M.large) if (!largeFile(l)) late.push(l);
  if (zips.length || late.length) {
    const rel = await release();
    if (rel) for (const x of [...zips, ...late]) { const a = rel.assets.find((a) => a.size === x.bytes && path.extname(a.name).toLowerCase() === path.extname(x.name).toLowerCase()); if (a) await download(a, rel.headers, path.join(DIR, x.name)); }
    else say(`No release "${M.release}" is visible at ${page}`);
  }
  const missing = []; for (const z of M.zips) if (!(await zipFile(z))) missing.push(z.name);
  if (missing.length) throw new Stop(`Missing or damaged: ${missing.join(", ")}.\nEither put them into ${DIR}, or add them to the release "${M.release}" (${page}). A draft release needs a GitHub sign-in: run "gh auth login" once.`);
  say(`All ${M.zips.length} ZIP files are present and unchanged.`);
  const rest = M.large.filter((l) => !largeFile(l));
  if (rest.length) say(`${rest.length} of ${M.large.length} large files are not there. The app works without them. To add them, put them into ${DIR} or into the release and run this again:\n${rest.map((l) => `  ${l.name}\n    ${l.drive}`).join("\n")}`);
}

async function load() {
  const env = existsSync(path.join(ROOT, ".env")) ? Object.fromEntries(readFileSync(path.join(ROOT, ".env"), "utf8").split("\n").map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")])) : {};
  if (process.env.MATERIALS_URL && !(process.env.MATERIALS_EMAIL && process.env.MATERIALS_PASSWORD)) throw new Stop("For a deployed installation also set MATERIALS_EMAIL and MATERIALS_PASSWORD.");
  if (/^http:/.test(BASE) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(BASE)) throw new Stop("MATERIALS_URL has to start with https://, otherwise the password would be sent readable.");
  let cookie = "";
  const call = async (method, url, body) => {
    let r; for (let i = 1; ; i++) { // reading may be repeated, so a short network fault does not end a long import
      try { r = await fetch(API + url, { method, headers: { cookie, ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}) }, body: body && !(body instanceof FormData) ? JSON.stringify(body) : body }); if (method !== "GET" || ![502, 503, 504].includes(r.status) || i > 20) break; }
      catch (e) { if (method !== "GET" || i > 20) throw new Stop(`${BASE} cannot be reached: ${e.cause?.code ?? e.message}. It is safe to run this again.`); }
      await sleep(3000);
    }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Stop(`${method} ${url}: ${j.error?.message ?? r.status}`), { status: r.status });
    if (url === "/auth/login") cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return j.data;
  };
  try { await call("POST", "/auth/login", { email: process.env.MATERIALS_EMAIL || env.ADMIN_EMAIL, password: process.env.MATERIALS_PASSWORD || env.ADMIN_PASSWORD }); }
  catch (e) { throw e.status === 401 ? new Stop("The administrator password was changed in the app. Run again with MATERIALS_PASSWORD=<your password>.") : e; }

  const count = {}, failed = [], add = (o) => (count[o] = (count[o] ?? 0) + 1);
  for (const z of M.zips) {
    const f = new FormData(); f.set("visibility", "PUBLIC"); f.set("file", await openAsBlob(await zipFile(z)), z.name);
    let run = await call("POST", "/imports", f);
    do { await sleep(1000); run = await call("GET", `/imports/${run.id}`); } while (run.status === "RUNNING");
    for (const l of run.logs) { add(l.outcome); if (l.outcome === "FAILED") failed.push(`${l.item}: ${l.detail}`); }
    if (run.logs.length !== z.files) failed.push(`${z.name}: ${run.logs.length} of ${z.files} files were handled`);
    say(`${z.name}: ${run.logs.length} files handed over`);
  }
  let subjects = await call("GET", "/subjects"); const extra = {};
  for (const l of M.large) {
    const file = largeFile(l); if (!file) continue;
    const f = new FormData(); f.set("subjectId", subjects.find((s) => s.code === l.subject).id); f.set("category", l.category); f.set("visibility", "PUBLIC"); f.set("files", await openAsBlob(file), l.name);
    try { add((await call("POST", "/uploads", f))[0].outcome ?? "IMPORTED"); extra[l.subject] = (extra[l.subject] ?? 0) + 1; say(`${l.name}: handed over`); } catch (e) { failed.push(`${l.name}: ${e.message}`); }
  }
  say(`Reading the documents. This takes a while; the app can be used meanwhile.`);
  let last = 0, state;
  for (;;) {
    state = await call("GET", "/admin/overview"); const open = (state.jobs.QUEUED ?? 0) + (state.jobs.RUNNING ?? 0);
    if (!open) break;
    if (Date.now() - last > 60_000) { say(`${open} steps left`); last = Date.now(); }
    await sleep(3000);
  }
  // Files are compared exactly. Papers and questions are read by OCR, whose version differs between computers, so they may differ by up to 5 %.
  subjects = await call("GET", "/subjects"); let ok = !failed.length && !state.failed && !state.jobs.FAILED; const near = (a, b) => a >= Math.floor(b * 0.95);
  say(`Handed over: ${Object.entries(count).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(", ")}. Failed documents: ${state.failed}. Failed steps: ${state.jobs.FAILED ?? 0}.`);
  for (const [code, e] of Object.entries(M.expected)) {
    const s = subjects.find((x) => x.code === code), files = e.materials + (extra[code] ?? 0), good = s && s.materials >= files && near(s.papers, e.papers) && near(s.questions, e.questions); ok &&= !!good;
    say(`${good ? "OK  " : "DIFF"} ${code} ${s?.name}: ${s?.materials} files (expected ${files}), ${s?.papers} papers (${e.papers}), ${s?.questions} exam questions (${e.questions})`);
  }
  for (const f of failed) say(`FAILED ${f}`);
  if (!ok) throw new Stop("The import finished with differences, see above. It is safe to run it again: files that are already there are skipped.");
  say("Done. All course material is in the app and the counts match.");
}

const step = { fetch: collect, import: load }[process.argv[2]];
if (!step) { console.error("Usage: materials.mjs fetch|import"); process.exit(2); }
try { await step(); } catch (e) { console.error(`[materials] ${e instanceof Stop ? e.message : e.stack}`); process.exit(1); }
