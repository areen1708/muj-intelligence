/** Integration tests: real database, real document service, synthetic Operating Systems fixtures. */
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { ROOT, storageDir } from "../src/config.ts";
import { ai } from "../src/lib/ai.ts";
import { hashPassword } from "../src/lib/auth.ts";
import { db } from "../src/lib/db.ts";
import { seedCatalogue } from "../src/scripts/catalogue.ts";
import { drain, enqueue } from "../src/services/jobs.ts";
import { zip } from "./zip.ts";

const app = createApp(), P = "a-long-password", FX = path.join(ROOT, "tests/fixtures/generated"), fx = (f: string) => path.join(FX, `CSC2201_${f}`);
type Agent = ReturnType<typeof request.agent>;
const agent = async (email: string, role?: string): Promise<Agent> => { const a = request.agent(app); await a.post("/api/v1/auth/register").send({ email, name: email.split("@")[0], password: P }).expect(200); if (role) await db.user.update({ where: { email }, data: { role: role as any } }); return a; };
const get = async (a: Agent, u: string) => (await a.get(`/api/v1${u}`).expect(200)).body.data;
const post = async (a: Agent, u: string, b: object = {}) => { const r = await a.post(`/api/v1${u}`).send(b); if (r.status !== 200) throw new Error(`${u} → ${r.status} ${r.text}`); return r.body.data; };
const up = async (a: Agent, f: string, category: string, x: Record<string, string> = {}) => { const q = a.post("/api/v1/uploads").field("subjectId", os).field("category", category).attach("files", fx(f)); for (const [k, v] of Object.entries(x)) q.field(k, v); const r = await q; if (r.status !== 200) throw new Error(r.text); return r.body.data[0]; };
let os: string, admin: Agent, alice: Agent, bob: Agent, lecture: string, ete: string; const PUB = { visibility: "PUBLIC" };

beforeAll(async () => {
  const t = await db.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${t.map((x) => `"${x.tablename}"`).join(", ")} CASCADE`);
  await seedCatalogue(); await seedCatalogue();
  os = (await db.subject.findFirstOrThrow({ where: { code: "CSC2201" } })).id;
  [admin, alice, bob] = [await agent("admin@t.test", "ADMIN"), await agent("alice@t.test"), await agent("bob@t.test")];
  await up(admin, "Course_Handout.pdf", "HANDOUT", PUB); ete = (await up(admin, "ETE_2023-24.pdf", "PYQ", PUB)).resourceId;
  for (const f of ["ETE_2024-25.pdf", "MTE_2024-25.pdf"]) await up(admin, f, "PYQ", PUB);
  lecture = (await up(admin, "Lecture_07_Memory_Management.pptx", "LECTURE_PPT", PUB)).resourceId; await up(admin, "Tutorial_3.pdf", "TUTORIAL", PUB);
  await drain();
});
afterAll(async () => { await db.$disconnect(); await rm(storageDir, { recursive: true, force: true }); });

describe("catalogue", () => {
  it("holds MUJ B.Tech CSE Semester 4 only, and is idempotent", async () => {
    const s = await get(alice, "/subjects"); expect(s.map((x: any) => x.code)).toEqual(["CSC2201", "CSC2202", "CSC2203", "CSC2204", "LLC2211", "CSC2230", "CSC2231", "CSC2232", "CSCXXXX"]); expect(s.filter((x: any) => !x.codeConfirmed).map((x: any) => x.name)).toEqual(["Project Based Learning - 1"]);
    expect([(await get(alice, "/universities")).length, (await get(alice, "/branches")).length, (await get(alice, "/semesters")).map((x: any) => x.number)]).toEqual([1, 1, [4]]);
  });
  it("adds subjects as unconfirmed and needs a source to confirm", async () => {
    await alice.post("/api/v1/admin/subjects").send({ code: "CSE2240", name: "Automata" }).expect(403);
    const s = await post(admin, "/admin/subjects", { code: "CSE2240", name: "Automata and Compiler Design" }); expect(s.codeConfirmed).toBe(false);
    await admin.patch(`/api/v1/admin/subjects/${s.id}`).send({ codeConfirmed: true }).expect(400); await db.subject.delete({ where: { id: s.id } });
  });
});
describe("accounts", () => {
  it("two-step sign-in asks for a code once it is switched on", async () => {
    const { codeAt } = await import("../src/lib/totp.ts"), body = { email: "admin@t.test", password: "correct horse battery" };
    expect((await alice.post("/api/v1/auth/2fa/setup").send({ password: "x" })).status).toBe(403);
    const user = await db.user.findUniqueOrThrow({ where: { email: body.email } }), old = user.passwordHash, { hashPassword } = await import("../src/lib/auth.ts");
    await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(body.password) } });
    const { secret } = (await admin.post("/api/v1/auth/2fa/setup").send({ password: body.password }).expect(200)).body.data;
    await request(app).post("/api/v1/auth/login").send(body).expect(200); // not yet confirmed
    await admin.post("/api/v1/auth/2fa/enable").send({ code: "000000" === codeAt(secret) ? "111111" : "000000" }).expect(400);
    await admin.post("/api/v1/auth/2fa/enable").send({ code: codeAt(secret) }).expect(200);
    const no = await request(app).post("/api/v1/auth/login").send(body).expect(401); expect(no.body.error.code).toBe("CODE_REQUIRED");
    await request(app).post("/api/v1/auth/login").send({ ...body, code: codeAt(secret) }).expect(200);
    const listed = JSON.stringify([(await admin.get("/api/v1/admin/users")).body, (await admin.get("/api/v1/auth/export")).body, (await admin.get("/api/v1/auth/me")).body]); expect(listed).not.toContain(secret);
    await admin.post("/api/v1/auth/2fa/disable").send({ code: codeAt(secret) }).expect(200); await db.user.update({ where: { id: user.id }, data: { passwordHash: old } });
  });
  it("cuts long page text into pieces that cover all of it", async () => { const { pieces } = await import("../src/services/pipeline.ts"), t = Array.from({ length: 5000 }, (_, i) => i % 10).join(""); const p = pieces(t); expect(p.length).toBeGreaterThan(3); expect(p.every((x) => x.length <= 1200)).toBe(true); expect(t.endsWith(p.at(-1)!)).toBe(true); expect(pieces("short")).toEqual(["short"]); });
  it("uses the AI model only when asked, keeps to the daily limit and reuses a paid answer", async () => {
    const { cfg } = await import("../src/config.ts"), real = globalThis.fetch; let calls = 0;
    vi.stubGlobal("fetch", (u: any, o: any) => (String(u).includes("generativelanguage") ? (calls++, Promise.resolve(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Paging splits memory into frames [1]." }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }), { status: 200 }))) : real(u, o)));
    Object.assign(cfg, { LLM_PROVIDER: "gemini", LLM_MODEL: "m", LLM_INPUT_USD_PER_MTOK: 1, AI_DAILY_LIMIT: 1 });
    try {
      const ask = async (who: Agent, message: string, ai: boolean) => (await who.post("/api/v1/ai/chat").send({ subjectId: os, message, ai }).expect(200)).body.data.message;
      expect((await ask(alice, "Explain paging", false)).engine).toBe("extractive"); expect(calls).toBe(0);
      expect((await ask(alice, "Explain paging", true)).engine).toBe("gemini/m"); expect(calls).toBe(1);
      expect((await ask(bob, "explain  PAGING?", true)).engine).toBe("gemini/m"); expect(calls).toBe(1); // cached, and costs Bob nothing
      expect((await get(bob, "/ai/status")).left).toBe(1);
      const over = await ask(alice, "What is thrashing and paging", true); expect(over.engine).toBe("extractive"); expect(over.meta.notes.join()).toContain("today"); expect(calls).toBe(1);
    } finally { Object.assign(cfg, { LLM_PROVIDER: "none", LLM_MODEL: "", LLM_INPUT_USD_PER_MTOK: 0, AI_DAILY_LIMIT: 10 }); vi.unstubAllGlobals(); }
  });
  it("an administrator can give a student a new password, not another administrator", async () => {
    const carol = await agent("carol@t.test"), u = await db.user.findUniqueOrThrow({ where: { email: "carol@t.test" } }), boss = await db.user.findUniqueOrThrow({ where: { email: "admin@t.test" } });
    expect((await alice.post(`/api/v1/admin/users/${u.id}/reset-password`)).status).toBe(403); await admin.post(`/api/v1/admin/users/${boss.id}/reset-password`).expect(403);
    const { password } = (await admin.post(`/api/v1/admin/users/${u.id}/reset-password`).expect(200)).body.data;
    await request(app).post("/api/v1/auth/login").send({ email: "carol@t.test", password }).expect(200); expect((await carol.get("/api/v1/bookmarks")).status).toBe(401);
    await db.user.delete({ where: { id: u.id } });
  });
  it("moves the database and every file from another installation", async () => {
    const { move } = await import("../src/services/move.ts"), { backup } = await import("../src/services/backup.ts"), { LocalStorage, storage } = await import("../src/lib/storage.ts"), { cp, mkdtemp, rm } = await import("node:fs/promises"), { storageDir } = await import("../src/config.ts"), { tmpdir } = await import("node:os"), path = await import("node:path");
    await backup(); const dir = await mkdtemp(path.join(tmpdir(), "old-")); await cp(storageDir, dir, { recursive: true });
    const v = await db.resourceVersion.findFirstOrThrow({ orderBy: { id: "asc" } }); await storage.remove(v.storageKey); const users = await db.user.count(); await db.user.create({ data: { email: "gone@t.test", name: "g", passwordHash: "x" } });
    const r = await move(new LocalStorage(dir)); expect(r.missing).toEqual([]); expect(r.files).toBeGreaterThan(3); expect(await db.user.count()).toBe(users); expect((await storage.get(v.storageKey)).length).toBeGreaterThan(0); await rm(dir, { recursive: true });
  });
  it("a database backup brings back every row", async () => {
    const { backup, restore } = await import("../src/services/backup.ts"), count = async () => [await db.user.count(), await db.question.count(), await db.documentPage.count(), (await db.$queryRaw<{ n: bigint }[]>`SELECT count(embedding) n FROM "DocumentPage"`)[0].n];
    const before = await count(), one = await db.question.findFirstOrThrow({ orderBy: { id: "asc" } }); await backup("backups/test.json.gz");
    await db.question.deleteMany({}); expect(await db.question.count()).toBe(0);
    await restore("backups/test.json.gz"); expect(await count()).toEqual(before); expect(await db.question.findUnique({ where: { id: one.id } })).toEqual(one);
  });
  it("counts signed-in people by session and strangers by address", async () => { const { requestKey } = await import("../src/app.ts"); const ip = "203.0.113.7"; expect(requestKey({ cookies: { muj_session: "a" }, ip })).not.toBe(requestKey({ cookies: { muj_session: "b" }, ip })); expect(requestKey({ cookies: {}, ip })).toBe(ip); });
  it("searches the question text", async () => { const all = await get(alice, `/subjects/${os}/questions?pageSize=200`), found = await get(alice, `/subjects/${os}/questions?pageSize=200&q=PAGING`); expect(found.length).toBeGreaterThan(0); expect(found.length).toBeLessThan(all.length); for (const x of found) expect(x.text.toLowerCase()).toContain("paging"); });
  it("signs in with a numeric ID but registers only with an email", async () => { const r = request(app); await r.post("/api/v1/auth/login").send({ email: "1234567890", password: "wrong-password" }).expect(401); await r.post("/api/v1/auth/register").send({ email: "1234567890", name: "x", password: "long-enough-password" }).expect(400); await r.post("/api/v1/auth/login").send({ email: "not-an-id", password: "wrong-password" }).expect(400); });
  it("rejects weak, duplicate and wrong credentials", async () => { const r = request(app); await r.post("/api/v1/auth/register").send({ email: "x@t.test", name: "x", password: "short" }).expect(400); await r.post("/api/v1/auth/register").send({ email: "ALICE@t.test", name: "x", password: P }).expect(409); await r.post("/api/v1/auth/login").send({ email: "alice@t.test", password: "wrong-password" }).expect(401); await r.get("/api/v1/subjects").expect(401); });
  it("needs the invite code when one is set, and says nothing about existing accounts without it", async () => {
    const { cfg } = await import("../src/config.ts"), reg = (email: string, invite?: string) => request(app).post("/api/v1/auth/register").send({ email, name: "n", password: P, invite });
    expect((await request(app).get("/api/v1/auth/signup")).body.data).toEqual({ inviteRequired: false }); cfg.SIGNUP_CODE = "friends-only-2026";
    try {
      expect((await request(app).get("/api/v1/auth/signup")).body.data).toEqual({ inviteRequired: true });
      for (const [mail, code] of [["new@t.test", undefined], ["new@t.test", ""], ["new@t.test", "friends-only-2025"], ["alice@t.test", "wrong"]] as const) { const r = await reg(mail, code); expect([r.status, r.body.error.code, r.headers["set-cookie"]]).toEqual([403, "INVITE_REQUIRED", undefined]); }
      expect(await db.user.findUnique({ where: { email: "new@t.test" } })).toBeNull(); await reg("new@t.test", " friends-only-2026 ").expect(200);
      await request(app).post("/api/v1/auth/login").send({ email: "alice@t.test", password: P }).expect(200);
    } finally { cfg.SIGNUP_CODE = undefined; }
  });
  it("nothing but sign-in is available without an account, and pages ask search engines to stay away", async () => {
    const { registry } = await import("../src/lib/router.ts"); expect(registry.filter((r) => r.spec.public).map((r) => `${r.method} ${r.path}`).sort()).toEqual(["get /auth/me", "get /auth/signup", "post /auth/login", "post /auth/logout", "post /auth/register"]);
    for (const r of registry.filter((r) => !r.spec.public)) expect((await (request(app) as any)[r.method](`/api/v1${r.path.replace(/:\w+/g, "1")}`)).status, `${r.method} ${r.path}`).toBe(401);
    for (const q of ["", "?original=true"]) await request(app).get(`/api/v1/documents/${ete}/file${q}`).expect(401);
    expect((await request(app).get("/api/health")).headers["x-robots-tag"]).toBe("noindex, nofollow");
  });
  it("limits what one student can store, but not reviewers", async () => {
    const { cfg } = await import("../src/config.ts"), was = cfg.STUDENT_STORAGE_MB, send = (a: Agent) => a.post("/api/v1/uploads").field("subjectId", os).field("category", "FACULTY_NOTES").attach("files", Buffer.alloc(1500, "Paging notes. "), "quota.txt");
    try { cfg.STUDENT_STORAGE_MB = 0.001; const r = await send(bob); expect([r.status, r.body.error.code]).toEqual([413, "QUOTA"]); const ok = await send(admin); expect(ok.status).toBe(200); await admin.delete(`/api/v1/documents/${ok.body.data[0].resourceId}`).expect(200); } finally { cfg.STUDENT_STORAGE_MB = was; await drain(); }
  });
  it("the reset command replaces the password and signs out every device", async () => {
    const a = await agent("forgot@t.test"), { execFileSync } = await import("node:child_process"), out = execFileSync("npm", ["run", "-s", "account", "--", "reset", "FORGOT@t.test"], { cwd: path.join(ROOT, "apps/api"), encoding: "utf8" });
    expect((await a.get("/api/v1/subjects")).status).toBe(401); await request(app).post("/api/v1/auth/login").send({ email: "forgot@t.test", password: P }).expect(401);
    await request(app).post("/api/v1/auth/login").send({ email: "forgot@t.test", password: out.match(/: (\S+)\n/)![1] }).expect(200);
  });
  it("cannot self-assign a role", async () => { await request(app).post("/api/v1/auth/register").send({ email: "evil@t.test", name: "e", password: P, role: "ADMIN" }).expect(200); expect((await db.user.findUniqueOrThrow({ where: { email: "evil@t.test" } })).role).toBe("STUDENT"); await alice.patch("/api/v1/auth/me").send({ role: "ADMIN" }).expect(200); expect((await get(alice, "/auth/me")).role).toBe("STUDENT"); });
  it("stores only a hash of the session token and refuses other origins", async () => { const r = await request(app).post("/api/v1/auth/login").send({ email: "bob@t.test", password: P }), c = r.headers["set-cookie"][0]; expect(c).toMatch(/HttpOnly.*SameSite=Lax/i); const token = c.match(/muj_session=([^;]+)/)![1]; expect(await db.session.findUnique({ where: { id: token } })).toBeNull(); await bob.post("/api/v1/ai/chat").set("Origin", "https://evil.example").send({}).expect(403); });
  it("every admin route refuses students", async () => { const { registry } = await import("../src/lib/router.ts"); const rs = registry.filter((r) => r.path.startsWith("/admin") || r.path.startsWith("/imports")); expect(rs.length).toBeGreaterThan(25); for (const r of rs) expect((await (alice as any)[r.method](`/api/v1${r.path.replace(/:\w+/g, "1")}`).send({})).status, `${r.method} ${r.path}`).toBe(403); });
});
describe("exam intelligence", () => {
  it("counts distinct papers for a topic with real marks and labels", async () => {
    const t = (await get(alice, `/subjects/${os}/topics`)).find((x: any) => x.name === "Paging"), d = await get(alice, `/topics/${t.id}`);
    expect(d.stat).toMatchObject({ papers: 2, eligiblePapers: 3 }); expect(d.questions.map((q: any) => [q.examination.academicYear, q.label, q.marks])).toEqual([["2024-25", "Q1(a)", 6], ["2023-24", "Q1(a)", 5], ["2023-24", "Q4", 10]]); expect(d.slides[0]).toMatchObject({ resourceId: lecture, title: "Paging" });
  });
  it("heatmap cells equal the questions behind them", async () => { const h = await get(alice, `/subjects/${os}/heatmap`); for (const r of h.rows.slice(0, 6)) for (const c of r.cells) { const q = await alice.get(`/api/v1/subjects/${os}/questions?topicId=${r.topicId}&examinationId=${c.examId}`); expect(q.body.meta.total, `${r.name}`).toBe(c.questions); } });
  it("a re-uploaded paper is refused by hash, and a re-export is marked as duplicate without changing statistics", async () => {
    const before = await get(alice, `/subjects/${os}/analytics`); expect((await up(admin, "ETE_2023-24.pdf", "PYQ", PUB)).outcome).toBe("DUPLICATE"); const r = await up(admin, "ETE_2023-24_reupload.pdf", "PYQ", PUB); expect(r.outcome).toBe("IMPORTED"); await drain();
    const after = await get(alice, `/subjects/${os}/analytics`); expect(after.summary.duplicatesIgnored).toBe(1); expect(after.summary.papers).toBe(before.summary.papers); expect(after.topics.map((t: any) => [t.name, t.papers, t.totalMarks, t.score]).sort()).toEqual(before.topics.map((t: any) => [t.name, t.papers, t.totalMarks, t.score]).sort()); expect((await get(alice, `/documents/${r.resourceId}`)).examination.duplicateOf.resourceId).toBe(ete);
  });
  it("reviewer corrections survive re-analysis", async () => {
    const q = (await get(admin, `/documents/${ete}/questions`))[2], ts = await get(admin, `/subjects/${os}/topics`), sw = ts.find((t: any) => t.name === "Swapping"); await admin.patch(`/api/v1/admin/questions/${q.id}`).send({ topicIds: [sw.id], marks: 3 }).expect(200); await drain();
    const x = await get(alice, `/questions/${q.id}`); expect([x.marks, x.topics.map((t: any) => t.name)]).toEqual([3, ["Swapping"]]); await admin.patch(`/api/v1/admin/questions/${q.id}`).send({ topicIds: [ts.find((t: any) => t.name === "Thrashing").id], marks: 2 }).expect(200); await drain();
  });
});
describe("smart reader", () => {
  it("underlines Paging on its own slide with a live score, inside the page", async () => { const { annotations: a, suggestions } = await get(alice, `/documents/${lecture}/annotations`), x = a.filter((n: any) => n.topicName === "Paging" && n.page === 5 && n.target === "PHRASE"); expect(x.length).toBeGreaterThan(0); expect(x[0]).toMatchObject({ papers: 2, eligiblePapers: 3 }); for (const n of a) for (const [x0, y0, x1, y1] of n.rects) expect(x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1 && x1 > x0 && y1 > y0).toBe(true); expect(a.every((n: any) => !["UNCERTAIN", "RELATED"].includes(n.kind))).toBe(true); expect(Array.isArray(suggestions)).toBe(true); });
  it("removed highlights stay removed after re-analysis", async () => { const n = (await get(admin, `/documents/${lecture}/annotations`)).annotations[0]; await admin.patch(`/api/v1/admin/annotations/${n.id}`).send({ status: "REJECTED" }).expect(200); await enqueue("ANALYSE_SUBJECT", { subjectId: os }); await drain(); const again = (await get(admin, `/documents/${lecture}/annotations`)).annotations; expect(again.some((y: any) => y.page === n.page && y.topicId === n.topicId && y.text === n.text && JSON.stringify(y.rects) === JSON.stringify(n.rects))).toBe(false); await db.annotation.update({ where: { id: n.id }, data: { status: "AUTO" } }); });
  it("serves the PDF rendition and the untouched original", async () => { const raw = await readFile(fx("Lecture_07_Memory_Management.pptx")), bin = (r: any, cb: any) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)).on("end", () => cb(null, Buffer.concat(c))); }; const o = await alice.get(`/api/v1/documents/${lecture}/file?original=true`).buffer().parse(bin); expect(o.body.equals(raw)).toBe(true); const f = await alice.get(`/api/v1/documents/${lecture}/file`).buffer().parse(bin); expect(f.body.subarray(0, 5).toString()).toBe("%PDF-"); });
  it("a new lecture version replaces all annotations", async () => { const old = (await get(alice, `/documents/${lecture}/annotations`)).annotations.map((a: any) => a.id), r = await up(admin, "Lecture_07_Memory_Management_v2.pptx", "LECTURE_PPT", { replaceResourceId: lecture, ...PUB }); expect(r.outcome).toBe("UPDATED"); expect((await get(alice, `/documents/${lecture}`)).currentVersion.version).toBe(1); await drain(); const d = await get(alice, `/documents/${lecture}`); expect(d.currentVersion.version).toBe(2); const now = (await get(alice, `/documents/${lecture}/annotations`)).annotations; expect(now.length).toBeGreaterThan(0); expect(now.some((a: any) => old.includes(a.id))).toBe(false); expect(await db.annotation.count({ where: { id: { in: old } } })).toBe(0); });
});
describe("private documents", () => {
  let mine: string; beforeAll(async () => { mine = (await up(alice, "Lecture_05_Processes_and_Deadlock.pdf", "LECTURE_PDF", PUB as any).catch(async () => up(alice, "Lecture_05_Processes_and_Deadlock.pdf", "LECTURE_PDF"))).resourceId; await drain(); });
  it("students cannot publish directly", async () => { expect((await db.resource.findUniqueOrThrow({ where: { id: mine } })).visibility).toBe("PRIVATE"); await alice.patch(`/api/v1/documents/${mine}`).send({ visibility: "PUBLIC" }).expect(403); });
  it("the owner can read it, with highlights from public papers", async () => { expect((await get(alice, `/documents/${mine}/annotations`)).annotations.length).toBeGreaterThan(0); });
  it("nobody else can reach it: not by id, list, search, topic page or tutor, not even an admin", async () => {
    for (const a of [bob, admin]) {
      for (const u of ["", "/file", "/pages", "/annotations", "/questions", "/important-slides"]) await a.get(`/api/v1/documents/${mine}${u}`).expect(404);
      const text = JSON.stringify([await get(a, `/subjects/${os}/resources`), await get(a, "/search?q=critical section turn and flag"), await get(a, "/search/suggest?q=Lecture 05"), await get(a, `/topics/${(await get(a, `/subjects/${os}/topics`)).find((t: any) => t.name === "Semaphores").id}`), await post(a, "/ai/chat", { subjectId: os, message: "Explain Peterson's solution with turn and flag" }), await get(a, "/home")]);
      expect(text).not.toContain(mine); expect(text).not.toContain("two shared variables, turn and flag"); await a.delete(`/api/v1/documents/${mine}`).expect(404); await a.post("/api/v1/personal-notes").send({ resourceId: mine, page: 1, content: "x" }).expect(404);
    }
    const r = await post(alice, "/ai/chat", { subjectId: os, message: "Explain Peterson's solution with turn and flag" }); expect(r.message.citations.some((c: any) => c.resourceId === mine)).toBe(true);
  });
  it("uploading the same file does not reveal that someone else has it", async () => { const r = await up(bob, "Lecture_05_Processes_and_Deadlock.pdf", "LECTURE_PDF"); expect(r.outcome).toBe("IMPORTED"); await drain(); await bob.delete(`/api/v1/documents/${r.resourceId}`).expect(200); });
  it("private papers never enter shared statistics", async () => { const b = (await get(alice, `/subjects/${os}/analytics`)).summary; await up(alice, "MAKEUP_2022-23_scanned.pdf", "PYQ"); await drain(); expect((await get(alice, `/subjects/${os}/analytics`)).summary).toEqual(b); });
  it("submit, then approve, shares it", async () => { await alice.patch(`/api/v1/documents/${mine}`).send({ visibility: "PENDING" }).expect(200); await bob.get(`/api/v1/documents/${mine}`).expect(404); await admin.patch(`/api/v1/documents/${mine}`).send({ visibility: "PUBLIC" }).expect(200); await drain(); await bob.get(`/api/v1/documents/${mine}`).expect(200); });
  it("other students' notes, cards, chats, plans and tests are separate", async () => { const c = await post(alice, "/flashcards", { subjectId: os, front: "f", back: "b" }); await bob.post(`/api/v1/flashcards/${c.id}/review`).send({ quality: 4 }).expect(404); const ch = (await get(alice, "/ai/conversations"))[0]; await bob.get(`/api/v1/ai/conversations/${ch.id}`).expect(404); await bob.post("/api/v1/ai/chat").send({ subjectId: os, message: "hi", conversationId: ch.id }).expect(404); });
});
describe("tutor (offline mode)", () => {
  it("answers in Hinglish with citations that open the right place", async () => { const q = (await get(alice, `/documents/${ete}/questions`))[0], { message: m } = await post(alice, "/ai/explain", { subjectId: os, questionId: q.id, language: "hinglish", mode: "exam" }); expect(m.engine).toBe("extractive"); expect(m.content).toMatch(/samajhte|poocha/); expect(m.citations[0]).toMatchObject({ resourceId: ete, page: q.page, questionId: q.id }); for (const c of m.citations) { const pg = await get(alice, `/documents/${c.resourceId}/pages`); expect(pg.some((x: any) => x.number === c.page)).toBe(true); } for (const n of m.content.matchAll(/\[(\d+)\]/g)) expect(m.citations.map((c: any) => c.marker)).toContain(Number(n[1])); });
  it("does not guess about things outside the material", async () => { const { message: m } = await post(alice, "/ai/chat", { subjectId: os, message: "What is the capital of France?", language: "english" }); expect(m.meta.supported).toBe(false); expect(m.citations).toHaveLength(0); });
});
describe("progress, coverage, planner", () => {
  it("coverage rises when a topic is completed and is stored", async () => { const t = (await get(bob, `/subjects/${os}/topics`)).find((x: any) => x.name === "Paging"), r = await bob.patch(`/api/v1/progress/${t.id}`).send({ state: "UNDERSTOOD", theory: true }).expect(200); expect(r.body.data.coverage).toBeGreaterThan(0); const c = await post(bob, "/coverage/calculate", { subjectId: os }); expect(c.average).toBe(r.body.data.coverage); expect(c.next.length).toBeGreaterThan(0); expect((await post(bob, "/coverage/calculate", { subjectId: os, tryTopicId: c.next[0].topicId })).whatIf.change).toBeGreaterThan(0); const p = await get(bob, "/progress"); expect(p.streak.days).toBe(1); expect(p.subjects.find((s: any) => s.id === os).states.UNDERSTOOD).toBe(1); });
  it("plans fit the time, tasks update progress, recalculation keeps finished work", async () => { const p = await post(bob, "/planner/generate", { subjectId: os, minutes: 180 }); expect(p.tasks.reduce((a: number, t: any) => a + t.minutes, 0)).toBeLessThanOrEqual(180); expect(p.summary.coverageAfter).toBeGreaterThan(p.summary.coverageBefore); const l = p.tasks.find((t: any) => t.kind === "LEARN"); await bob.patch(`/api/v1/plans/${p.id}/tasks/${l.id}`).send({ status: "DONE" }).expect(200); expect((await db.studentProgress.findFirst({ where: { topicId: l.topicId, user: { email: "bob@t.test" } } }))?.state).toBe("UNDERSTOOD"); const r = await post(bob, `/plans/${p.id}/recalculate`, { minutes: 60 }); expect(r.tasks[0]).toMatchObject({ id: l.id, status: "DONE" }); expect(r.tasks.slice(1).reduce((a: number, t: any) => a + t.minutes, 0)).toBeLessThanOrEqual(60); await alice.get(`/api/v1/plans/${p.id}`).expect(404); });
});
describe("mock tests, answers, notes, cards", () => {
  it("a generated numerical test hides answers until submitted and scores exact answers", async () => {
    const m = await post(bob, "/mock-exams/generate", { subjectId: os, mode: "numerical", totalMarks: 20 }); expect(JSON.stringify(m.questions)).not.toContain('"answer"'); const rows = await db.mockQuestion.findMany({ where: { mockExamId: m.id }, orderBy: { order: "asc" } }), a = await post(bob, `/mock-exams/${m.id}/attempts`); expect((await post(bob, `/mock-exams/${m.id}/attempts`)).id).toBe(a.id);
    const s = await post(bob, `/attempts/${a.id}/submit`, { answers: { [rows[0].id]: `${rows[0].solution}\nAnswer = ${rows[0].answer}`, [rows[1].id]: "Answer = 99999" } }); expect(s.evaluation.questions[rows[0].id].score).toBe(rows[0].marks); expect(s.evaluation.questions[rows[1].id].score).toBeLessThan(rows[1].marks / 2); expect(s.evaluation.label).toContain("not an official"); expect(s.evaluation.mistakesToCards).toBeGreaterThan(0); expect((await get(bob, `/mock-exams/${m.id}`)).questions[0].answer).toBeTruthy(); const pdf = await bob.get(`/api/v1/mock-exams/${m.id}/pdf`).expect(200); expect(pdf.headers["content-type"]).toContain("pdf");
  });
  it.each(["random", "repeated", "historical"])("%s mode uses real past questions", async (mode) => { const e = (await get(bob, `/subjects/${os}/analytics`)).exams[0], m = await post(bob, "/mock-exams/generate", { subjectId: os, mode, examinationId: e.id, totalMarks: mode === "random" ? 30 : undefined }); expect(m.questions.every((q: any) => q.source?.questionId)).toBe(true); if (mode === "random") expect(m.questions.reduce((a: number, q: any) => a + q.marks, 0)).toBeLessThanOrEqual(30); });
  it("evaluates typed answers and rejects nonsense", async () => { const q = (await get(bob, `/documents/${ete}/questions`))[0]; const g = await post(bob, "/answers/evaluate", { questionId: q.id, answer: "Paging divides logical memory into fixed size pages and physical memory into frames. The page table maps each page number to a frame number. A logical address is split into page number and offset." }), b = await post(bob, "/answers/evaluate", { questionId: q.id, answer: "Bananas are yellow and grow on trees in warm places." }); expect(g.score).toBeGreaterThan(b.score); expect(b.score).toBeLessThanOrEqual(1); expect(g.sources.length).toBeGreaterThan(0); });
  it("notes cite sources and export; cards export without spreadsheet formulas", async () => {
    const n = await post(bob, "/ai/generate-notes", { subjectId: os, kind: "complete" }); expect(n.content).toContain("## Sources"); for (const f of ["pdf", "docx", "md"]) await bob.get(`/api/v1/notes/${n.id}/export?format=${f}`).expect(200); await alice.get(`/api/v1/notes/${n.id}`).expect(404);
    expect((await post(bob, "/flashcards/generate", { subjectId: os })).added).toBeGreaterThan(3); expect((await post(bob, "/flashcards/generate", { subjectId: os })).added).toBe(0); await post(bob, "/flashcards", { subjectId: os, front: "=HYPERLINK(1)", back: "b" }); expect((await bob.get("/api/v1/flashcards-export?format=csv")).text).toContain(`"'=HYPERLINK(1)"`); const an = await bob.get("/api/v1/flashcards-export?format=anki"); expect(an.text.startsWith("#separator:tab")).toBe(true);
  });
});
describe("search", () => { it("tolerates typos and understands filters", async () => { expect((await get(bob, "/search?q=thrashng")).topics[0].name).toBe("Thrashing"); const n = await get(bob, "/search?q=os numericals"); expect(n.questions.length).toBeGreaterThan(2); expect(n.questions.every((q: any) => q.isNumerical)).toBe(true); expect((await get(bob, "/search?q=paging 6 marks")).questions.map((q: any) => q.marks)).toEqual([6]); }); });
describe("solved papers and handouts of other years", () => {
  /** A one-page PDF with one text line per entry. */
  const pdf = (lines: string[]) => {
    const body = `BT /F1 10 Tf 14 TL 50 790 Td ${lines.map((l) => `(${l.replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ")} ET`;
    const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${body.length} >>\nstream\n${body}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
    let out = "%PDF-1.4\n"; const at = objs.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; }), x = out.length;
    return Buffer.from(`${out}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`);
  };
  const head = ["End Term Examination, November 2024", "Course Code: CSC2203  Course: Computer Networks  Time: 3 hours  Max Marks: 50"];
  const Q = ["Explain the distance vector routing algorithm with a suitable network.", "Differentiate circuit switching from packet switching in detail.", "Describe the header format of the user datagram protocol.", "Why does the transmission control protocol need a three way handshake?", "Discuss how subnet masks divide an address block between offices."];
  let cn: string; const send = async (name: string, lines: string[], category: string, x: Record<string, string> = {}) => { const q = admin.post("/api/v1/uploads").field("subjectId", cn).field("category", category).field("visibility", "PUBLIC").attach("files", pdf(lines), name); for (const [k, v] of Object.entries(x)) q.field(k, v); return (await q.expect(200)).body.data[0].resourceId as string; };
  beforeAll(async () => { cn = (await db.subject.findFirstOrThrow({ where: { code: "CSC2203" } })).id; });
  it("counts a solved copy once and shows its answers under the question of the original", async () => {
    const paper = await send("CN_ETE_2024-25.pdf", [...head, ...Q.map((q, i) => `${i + 1}. ${q} [10]`)], "PYQ");
    const solved = await send("CN_ETE_2024-25 with Solns.pdf", [...head, ...Q.flatMap((q, i) => [`${i + 1}. ${q} [10]`, `Solution: Worked answer number ${i + 1} from the file.`])], "SOLUTION"); await drain(); await drain();
    const ex = await db.examination.findMany({ where: { subjectId: cn }, include: { questions: { orderBy: { order: "asc" } } } });
    expect(ex).toHaveLength(2); expect(ex.find((e) => e.resourceId === solved)!.duplicateOfId).toBe(ex.find((e) => e.resourceId === paper)!.id);
    const mine = ex.find((e) => e.resourceId === paper)!.questions; expect(mine).toHaveLength(5);
    const s = await get(alice, `/questions/${mine[2].id}/solutions`); expect(s.solutions).toHaveLength(1); expect(s.solutions[0]).toMatchObject({ content: "Worked answer number 3 from the file.", kind: "CONTRIBUTED", model: "printed" }); expect(s.solutions[0].citations[0].resourceId).toBe(solved);
  });
  it("keeps the syllabus of the newest own handout", async () => {
    const topic = (key: string) => db.topic.findFirst({ where: { subjectId: cn, name: { equals: key, mode: "insensitive" } } }), of = (code: string, name: string, a: string, b: string) => [`Course Name: ${name}`, `Course Code: ${code}`, "F. Syllabus:", `Wireless Networks: ${a}, Bluetooth pairing.`, `Security Basics: ${b}, Firewall rules.`, "Cloud Networks: Overlay design, Tenant isolation.", "Text Books: 1. Kurose"];
    await send("new handout 2026-27.pdf", of("CSC2203", "Computer Networks", "Roaming between cells", "Packet inspection"), "HANDOUT", { academicYear: "2026-27" }); await drain();
    await send("old handout 2024-25.pdf", of("CSC2203", "Computer Networks", "Token ring", "Dial-up access"), "HANDOUT", { academicYear: "2024-25" }); await drain();
    await send("other course.pdf", of("ECE3999", "Wireless Communication", "Antenna gain", "Spread spectrum"), "HANDOUT", { academicYear: "2027-28" }); await drain();
    const mods = await db.module.findMany({ where: { subjectId: cn, legacy: false } }); expect(new Set(mods.map((m) => m.number)).size).toBe(mods.length); expect(mods.find((m) => m.title === "Wireless Networks")!.number).toBe(1);
    const a = await get(alice, `/subjects/${cn}/analytics`); expect(a.summary.topics).toBe(await db.topic.count({ where: { subjectId: cn, legacy: false } })); expect(await db.topic.count({ where: { subjectId: cn, legacy: true } })).toBeGreaterThan(0); expect(a.summary.askedTopics).toBeLessThanOrEqual(a.summary.topics);
    expect(await topic("Roaming between cells")).toMatchObject({ legacy: false }); expect(await topic("Token ring")).toBeNull(); expect(await topic("Antenna gain")).toMatchObject({ legacy: true });
  });
});

describe("imports and jobs", () => {
  const wait = async (id: string) => { for (let i = 0; i < 100; i++) { const r = await get(admin, `/imports/${id}`); if (r.status !== "RUNNING") return r; await new Promise((x) => setTimeout(x, 100)); } throw new Error("import did not finish"); };
  it("imports a ZIP, reports failures honestly, and skips everything on a second run", async () => {
    const z = zip([{ name: "CSC2201/Assignment/CSC2201_Assignment_2.docx", data: await readFile(fx("Assignment_2.docx")) }, { name: "CSC2101/PYQ/ETE_2023-24.pdf", data: Buffer.from("%PDF-1.4") }, { name: "CSC2201/lecture.pdf", data: Buffer.from("not a pdf") }]), go = async () => wait((await admin.post("/api/v1/imports").attach("file", z, "a.zip").expect(200)).body.data.id);
    const a = await go(); expect(a.logs.map((l: any) => l.outcome).sort()).toEqual(["FAILED", "FAILED", "IMPORTED"]); expect(a.logs.find((l: any) => l.item === "ETE_2023-24.pdf").detail).toContain("not in the Semester 4 catalogue"); await drain(); const b = await go(); expect(b.logs.find((l: any) => l.item.includes("Assignment")).outcome).toMatch(/DUPLICATE|UNCHANGED/);
  });
  it("an import that is run again does not queue waiting files twice", async () => {
    const z = zip([{ name: "CSC2201/Lectures/again.txt", data: Buffer.from("Paging divides memory into frames of a fixed size.") }]), go = async () => wait((await admin.post("/api/v1/imports").attach("file", z, "a.zip").expect(200)).body.data.id);
    const [one, two] = [await go(), await go()], id = one.logs[0].resourceId; expect([one.logs[0].outcome, two.logs[0].outcome]).toEqual(["IMPORTED", "UNCHANGED"]);
    expect(await db.resourceVersion.count({ where: { resourceId: id } })).toBe(1); await admin.delete(`/api/v1/documents/${id}`).expect(200); await drain();
  });
  it("a manifest cannot reach hosts that are not authorised", async () => { const r = await wait((await admin.post("/api/v1/imports").attach("file", Buffer.from("filename,url,authorised\nCSC2201_ETE_2021-22.pdf,https://169.254.169.254/x.pdf,yes\n"), "m.csv").expect(200)).body.data.id); expect(r.logs[0]).toMatchObject({ outcome: "FAILED" }); expect(r.logs[0].detail).toContain("not on the list"); });
  it("recovers a job whose worker died, and leaves a healthy one alone", async () => { const v = (await db.resource.findUniqueOrThrow({ where: { id: ete } })).currentVersionId!, dead = await db.processingJob.create({ data: { type: "PROCESS_DOCUMENT", versionId: v, subjectId: os, status: "RUNNING", attempts: 1, heartbeat: new Date(Date.now() - 200_000) } }), live = await db.processingJob.create({ data: { type: "PROCESS_DOCUMENT", versionId: v, status: "RUNNING", attempts: 1, heartbeat: new Date() } }); await drain(); expect((await db.processingJob.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe("DONE"); expect((await db.processingJob.findUniqueOrThrow({ where: { id: live.id } })).status).toBe("RUNNING"); await db.processingJob.delete({ where: { id: live.id } }); });
  it("uses UTC even when the database runs in local time, so a running job is not started twice", async () => {
    const name = (await db.$queryRaw<{ n: string }[]>`SELECT current_database() n`)[0].n; await db.$executeRawUnsafe(`ALTER DATABASE "${name}" SET timezone = 'Asia/Kolkata'`);
    const { createPrisma } = await import("@muj/database"), local = createPrisma();
    try { const [r] = await local.$queryRaw<{ now: Date }[]>`SELECT now()::timestamp AS now`; expect(Math.abs(r.now.getTime() - Date.now())).toBeLessThan(60_000); }
    finally { await local.$disconnect(); await db.$executeRawUnsafe(`ALTER DATABASE "${name}" RESET timezone`); }
  });
  it("keeps the old version readable while the document service is down, then retries", async () => { const spy = vi.spyOn(ai, "extract").mockRejectedValueOnce(new Error("connection refused")); const v = (await db.resource.findUniqueOrThrow({ where: { id: ete } })).currentVersionId!, j = await enqueue("PROCESS_DOCUMENT", { versionId: v, subjectId: os }); await drain(); expect(await db.processingJob.findUniqueOrThrow({ where: { id: j.id } })).toMatchObject({ status: "QUEUED", attempts: 1 }); expect((await get(alice, `/documents/${ete}/questions`)).length).toBe(10); await db.processingJob.update({ where: { id: j.id }, data: { runAfter: new Date() } }); await drain(); expect((await db.processingJob.findUniqueOrThrow({ where: { id: j.id } })).status).toBe("DONE"); spy.mockRestore(); });
  it("a corrupt file fails once with a clear message", async () => { const r = (await alice.post("/api/v1/uploads").field("subjectId", os).field("category", "LECTURE_PDF").attach("files", Buffer.from("%PDF-1.4 broken"), "bad.pdf").expect(200)).body.data[0]; await drain(); const d = await get(alice, `/documents/${r.resourceId}`); expect(d.versions[0].status).toBe("FAILED"); expect(d.versions[0].statusDetail).toBeTruthy(); expect(d.versions[0].jobs[0].status).toBe("FAILED"); });
});
describe("deletion", () => {
  it("deleting an account erases private files and data but keeps approved shared ones", async () => { const keep = (await get(alice, `/subjects/${os}/resources?mine=true`)).filter((r: any) => r.visibility === "PUBLIC").map((r: any) => r.id), u = await db.user.findUniqueOrThrow({ where: { email: "alice@t.test" } }); expect((await alice.get("/api/v1/auth/export").expect(200)).body.data.chats.length).toBeGreaterThan(0); await alice.delete("/api/v1/auth/me").send({ password: "wrong-password" }).expect(400); await alice.delete("/api/v1/auth/me").send({ password: P }).expect(200); await alice.get("/api/v1/subjects").expect(401); expect(await db.resource.count({ where: { ownerId: u.id } })).toBe(0); expect(await db.resource.count({ where: { id: { in: keep } } })).toBe(keep.length); expect(await db.resource.count({ where: { visibility: "PRIVATE" } })).toBe(0); expect(await db.auditLog.count({ where: { userId: u.id } })).toBe(0); });
  it("the last administrator cannot leave", async () => { await admin.delete("/api/v1/auth/me").send({ password: P }).expect(409); });
});
