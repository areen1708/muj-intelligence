/** Integration tests: real database, real document service, synthetic Operating Systems fixtures. */
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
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
import { folderConnector, runFolderWatch, runImport, setFolderWatch } from "../src/services/importer.ts";
import { ingest } from "../src/services/uploads.ts";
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
  it("rejects weak, duplicate and wrong credentials", async () => { const r = request(app); await r.post("/api/v1/auth/register").send({ email: "x@t.test", name: "x", password: "short" }).expect(400); await r.post("/api/v1/auth/register").send({ email: "ALICE@t.test", name: "x", password: P }).expect(409); await r.post("/api/v1/auth/login").send({ email: "alice@t.test", password: "wrong-password" }).expect(401); await r.get("/api/v1/subjects").expect(401); });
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
describe("imports and jobs", () => {
  const wait = async (id: string) => { for (let i = 0; i < 100; i++) { const r = await get(admin, `/imports/${id}`); if (r.status !== "RUNNING") return r; await new Promise((x) => setTimeout(x, 100)); } throw new Error("import did not finish"); };
  it("imports a ZIP, reports failures honestly, and skips everything on a second run", async () => {
    const z = zip([{ name: "CSC2201/Assignment/CSC2201_Assignment_2.docx", data: await readFile(fx("Assignment_2.docx")) }, { name: "CSC2101/PYQ/ETE_2023-24.pdf", data: Buffer.from("%PDF-1.4") }, { name: "CSC2201/lecture.pdf", data: Buffer.from("not a pdf") }]), go = async () => wait((await admin.post("/api/v1/imports").attach("file", z, "a.zip").expect(200)).body.data.id);
    const a = await go(); expect(a.logs.map((l: any) => l.outcome).sort()).toEqual(["FAILED", "FAILED", "IMPORTED"]); expect(a.logs.find((l: any) => l.item === "ETE_2023-24.pdf").detail).toContain("not in the Semester 4 catalogue"); await drain(); const b = await go(); expect(b.logs.find((l: any) => l.item.includes("Assignment")).outcome).toMatch(/DUPLICATE|UNCHANGED/);
  });
  it("a manifest cannot reach hosts that are not authorised", async () => { const r = await wait((await admin.post("/api/v1/imports").attach("file", Buffer.from("filename,url,authorised\nCSC2201_ETE_2021-22.pdf,https://169.254.169.254/x.pdf,yes\n"), "m.csv").expect(200)).body.data.id); expect(r.logs[0]).toMatchObject({ outcome: "FAILED" }); expect(r.logs[0].detail).toContain("not on the list"); });
  it("recovers a job whose worker died, and leaves a healthy one alone", async () => { const v = (await db.resource.findUniqueOrThrow({ where: { id: ete } })).currentVersionId!, dead = await db.processingJob.create({ data: { type: "PROCESS_DOCUMENT", versionId: v, subjectId: os, status: "RUNNING", attempts: 1, heartbeat: new Date(Date.now() - 200_000) } }), live = await db.processingJob.create({ data: { type: "PROCESS_DOCUMENT", versionId: v, status: "RUNNING", attempts: 1, heartbeat: new Date() } }); await drain(); expect((await db.processingJob.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe("DONE"); expect((await db.processingJob.findUniqueOrThrow({ where: { id: live.id } })).status).toBe("RUNNING"); await db.processingJob.delete({ where: { id: live.id } }); });
  it("keeps the old version readable while the document service is down, then retries", async () => { const spy = vi.spyOn(ai, "extract").mockRejectedValueOnce(new Error("connection refused")); const v = (await db.resource.findUniqueOrThrow({ where: { id: ete } })).currentVersionId!, j = await enqueue("PROCESS_DOCUMENT", { versionId: v, subjectId: os }); await drain(); expect(await db.processingJob.findUniqueOrThrow({ where: { id: j.id } })).toMatchObject({ status: "QUEUED", attempts: 1 }); expect((await get(alice, `/documents/${ete}/questions`)).length).toBe(10); await db.processingJob.update({ where: { id: j.id }, data: { runAfter: new Date() } }); await drain(); expect((await db.processingJob.findUniqueOrThrow({ where: { id: j.id } })).status).toBe("DONE"); spy.mockRestore(); });
  it("a corrupt file fails once with a clear message", async () => { const r = (await alice.post("/api/v1/uploads").field("subjectId", os).field("category", "LECTURE_PDF").attach("files", Buffer.from("%PDF-1.4 broken"), "bad.pdf").expect(200)).body.data[0]; await drain(); const d = await get(alice, `/documents/${r.resourceId}`); expect(d.versions[0].status).toBe("FAILED"); expect(d.versions[0].statusDetail).toBeTruthy(); expect(d.versions[0].jobs[0].status).toBe("FAILED"); });
});
describe("local folder", () => {
  const root = path.join(storageDir, "../test-import"), put = async (rel: string, data: Buffer) => { await mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await writeFile(path.join(root, rel), data); };
  const opts = async () => ({ visibility: "PUBLIC" as const, universityId: (await db.university.findFirstOrThrow()).id }), who = async () => { const u = await db.user.findUniqueOrThrow({ where: { email: "admin@t.test" } }); return { id: u.id, role: u.role } as any; };
  it("files documents by their content, reports what it cannot place, and imports only changes later", async () => {
    await rm(root, { recursive: true, force: true });
    await put("scan0007.pdf", await readFile(fx("MAKEUP_2022-23_scanned.pdf"))); await put("Drive download.zip", zip([{ name: "Sem 4/Operating Systems/slides.pptx", data: await readFile(fx("Lecture_09_File_and_Disk.pptx")) }])); await put("CSC2203_ETE_2023-24.pdf", await readFile(fx("ETE_2023-24.pdf"))); await put(".hidden.pdf", Buffer.from("%PDF-1.4")); await put("half.pdf.crdownload", Buffer.from("x"));
    const r = await runImport(await who(), folderConnector(root), await opts()), by = (n: string) => r.logs.find((l) => l.item === n)!; expect(r.logs).toHaveLength(3);
    expect(by("scan0007.pdf")).toMatchObject({ outcome: "IMPORTED", detail: expect.stringContaining("Operating Systems") }); expect(by("slides.pptx").outcome).toMatch(/IMPORTED|DUPLICATE/); expect(by("CSC2203_ETE_2023-24.pdf")).toMatchObject({ outcome: "FAILED", detail: expect.stringMatching(/Computer Networks.*Operating Systems/) });
    await drain(); expect(await db.examination.findFirst({ where: { resourceId: by("scan0007.pdf").resourceId! } })).toMatchObject({ examType: "MAKEUP", academicYear: "2022-23" });
    const again = await runImport(await who(), folderConnector(root), await opts()); expect(again.logs.filter((l) => l.outcome === "IMPORTED")).toHaveLength(0); expect(again.logs.find((l) => l.item === "scan0007.pdf")!.outcome).toBe("UNCHANGED");
  });
  it("a watched folder imports once per change and waits for unfinished copies", async () => {
    await setFolderWatch({ userId: (await who()).id, signature: "", lastRun: "" }); expect(await runFolderWatch(root, 1e9)).toBeNull(); expect(await runFolderWatch(root, 0)).not.toBeNull(); expect(await runFolderWatch(root, 0)).toBeNull(); await put("Assignments/os work.docx", await readFile(fx("Assignment_2.docx"))); await utimes(path.join(root, "Assignments/os work.docx"), new Date(), new Date(Date.now() + 864e5)); expect((await runFolderWatch(root, 0))!.logs).toHaveLength(4); await setFolderWatch(null); expect(await runFolderWatch(root, 0)).toBeNull(); await drain();
  });
  it("students cannot start it", async () => { await alice.post("/api/v1/imports/folder").send({ authorised: true }).expect(403); await rm(root, { recursive: true, force: true }); });
});
describe("demo data", () => {
  it("cannot be mixed with real papers, and removal restores the official syllabus but keeps progress", async () => {
    const data = await readFile(fx("Lecture_05_Processes_and_Deadlock.pdf")), daa = (await db.subject.findFirstOrThrow({ where: { code: "CSC2202" } })).id, u = await db.user.findUniqueOrThrow({ where: { email: "admin@t.test" } }), user = { id: u.id, role: u.role } as any;
    await expect(ingest(user, "a.pdf", data, { subjectId: daa, category: "LECTURE_PDF", visibility: "PUBLIC", isDemo: true })).rejects.toMatchObject({ code: "REAL_DATA" });
    const names = async () => (await db.topic.findMany({ where: { subjectId: daa }, orderBy: { key: "asc" } })).map((t) => [t.key, t.origin, t.legacy]), before = await names(), t0 = await db.topic.findFirstOrThrow({ where: { subjectId: daa } });
    await post(admin, "/flashcards", { subjectId: daa, front: "mine", back: "kept" }); await admin.patch(`/api/v1/progress/${t0.id}`).send({ state: "MASTERED" }).expect(200);
    const v = await ingest(user, "demo.pdf", await readFile(fx("Course_Handout.pdf")), { subjectId: daa, category: "HANDOUT", visibility: "PRIVATE", isDemo: true }).catch((e) => e); expect(v.code).toBe("REAL_DATA");
    const r = await db.resource.create({ data: { subjectId: daa, category: "HANDOUT", title: "demo", visibility: "PUBLIC", ownerId: u.id, isDemo: true } }); await db.topic.create({ data: { subjectId: daa, name: "From demo", key: "from demo" } }); await db.flashcard.create({ data: { userId: u.id, subjectId: daa, front: "d", back: "d", origin: "EXTRACTED", citation: { resourceId: r.id } } });
    await expect(up(admin, "ETE_2023-24.pdf", "PYQ", PUB)).rejects.toThrow(); expect((await admin.post("/api/v1/imports/drive").send({ folder: "x".repeat(20), authorised: true })).status).toBeGreaterThanOrEqual(400);
    await alice.delete("/api/v1/admin/demo").expect(403); expect((await admin.delete("/api/v1/admin/demo").expect(200)).body.data).toEqual({ documents: 1, derived: 1 }); expect(await names()).toEqual(before);
    expect((await db.studentProgress.findFirstOrThrow({ where: { userId: u.id, topic: { subjectId: daa, key: t0.key } } })).state).toBe("MASTERED"); expect((await db.flashcard.findMany({ where: { userId: u.id, subjectId: daa } })).map((c) => c.front)).toEqual(["mine"]); await drain();
  });
});
describe("deletion", () => {
  it("deleting an account erases private files and data but keeps approved shared ones", async () => { const keep = (await get(alice, `/subjects/${os}/resources?mine=true`)).filter((r: any) => r.visibility === "PUBLIC").map((r: any) => r.id), u = await db.user.findUniqueOrThrow({ where: { email: "alice@t.test" } }); expect((await alice.get("/api/v1/auth/export").expect(200)).body.data.chats.length).toBeGreaterThan(0); await alice.delete("/api/v1/auth/me").send({ password: "wrong-password" }).expect(400); await alice.delete("/api/v1/auth/me").send({ password: P }).expect(200); await alice.get("/api/v1/subjects").expect(401); expect(await db.resource.count({ where: { ownerId: u.id } })).toBe(0); expect(await db.resource.count({ where: { id: { in: keep } } })).toBe(keep.length); expect(await db.resource.count({ where: { visibility: "PRIVATE" } })).toBe(0); expect(await db.auditLog.count({ where: { userId: u.id } })).toBe(0); });
  it("the last administrator cannot leave", async () => { await admin.delete("/api/v1/auth/me").send({ password: P }).expect(409); });
});
