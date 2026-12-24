import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import path from "node:path";
/** The 20-step acceptance scenario of the specification, through the real UI, API, document service and database.
 *  Documents are synthetic Operating Systems fixtures; "Paging" plays the part of "cache mapping", which is a Semester 3 topic. */
const fx = (f: string) => path.resolve(import.meta.dirname, "../fixtures/generated", `CSC2201_${f}`), PASS = "student-password";
const login = async (p: Page, email: string, pw: string) => { await p.goto("/"); await p.getByLabel("Email").fill(email); await p.getByLabel("Password").fill(pw); await p.getByRole("button", { name: "Sign in" }).click(); await expect(p.getByText("Hello,")).toBeVisible(); };
const get = async (r: APIRequestContext, u: string) => (await (await r.get(`/api/v1${u}`)).json()).data;
const settle = (r: APIRequestContext) => expect.poll(async () => { const j = (await get(r, "/admin/overview")).jobs; return [(j.QUEUED ?? 0) + (j.RUNNING ?? 0), j.FAILED ?? 0]; }, { timeout: 60_000, intervals: [500] }).toEqual([0, 0]);
async function upload(p: Page, files: string[], type: string) { await p.goto("/materials"); await p.getByRole("button", { name: "Upload", exact: true }).first().click(); const d = p.getByRole("dialog"); await d.locator("input[type=file]").setInputFiles(files.map(fx)); await d.getByLabel("Type").selectOption({ label: type }); await d.getByRole("button", { name: "Upload" }).click(); await expect(d).toBeHidden(); }
const row = (p: Page, title: string) => p.getByRole("listitem").filter({ has: p.getByRole("link", { name: title, exact: true }) });

test("twenty-step acceptance", async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await (await browser.newContext()).newPage(), s = await (await browser.newContext()).newPage(); let os = "", topicId = "", lecture = "";
  await test.step("1-4 the administrator uploads a handout, three papers and a lecture", async () => {
    await login(a, "admin@e2e.test", "e2e-admin-password"); os = (await get(a.request, "/subjects")).find((x: any) => x.code === "CSC2201").id;
    await upload(a, ["Course_Handout.pdf"], "Course handout"); await upload(a, ["ETE_2023-24.pdf", "ETE_2024-25.pdf", "MTE_2024-25.pdf"], "Previous year paper"); await upload(a, ["Lecture_07_Memory_Management.pptx"], "Lecture slides"); await settle(a.request);
  });
  await test.step("5-7 questions are extracted, Paging is identified and distinct papers are counted", async () => {
    const x = await get(a.request, `/subjects/${os}/analytics`); expect(x.summary).toMatchObject({ papers: 3, questions: 26 }); const t = x.topics.find((y: any) => y.name === "Paging"); topicId = t.topicId; const d = await get(a.request, `/topics/${topicId}`); expect(d.questions).toHaveLength(t.occurrences); expect(new Set(d.questions.map((q: any) => q.resource.id)).size).toBe(t.papers);
    await a.goto("/pyqs"); await expect(a.getByText("26 questions")).toBeVisible(); await a.getByLabel("Topic", { exact: true }).selectOption({ label: "Paging" }); await expect(a.getByRole("button", { name: "Explain paging with a neat diagram." })).toBeVisible();
  });
  await test.step("8-10 a student opens the smart reader and Paging is already underlined", async () => {
    await s.goto("/"); await s.getByRole("button", { name: "Create an account" }).click(); await s.getByLabel("Name").fill("Asha Student"); await s.getByLabel("Email").fill("asha@e2e.test"); await s.getByLabel("Password").fill(PASS); await s.getByLabel("Invite code").fill("e2e-invite-code"); await s.getByRole("button", { name: "Create account" }).click(); await expect(s.getByText("Hello, Asha")).toBeVisible();
    await s.getByRole("link", { name: "Smart Reader" }).click(); await s.getByRole("link", { name: /^5 Paging/ }).click(); await expect(s).toHaveURL(/page=5/); lecture = s.url().match(/read\/([^?]+)/)![1]; await expect(s.locator("[data-topic=Paging]").first()).toBeVisible();
    // The mark sits on the word itself: compare it with the text layer drawn by pdf.js.
    const mark = await s.locator("[data-topic=Paging]").first().boundingBox(), word = await s.locator(".textLayer span", { hasText: /^Paging$/ }).first().boundingBox(); expect(Math.abs(mark!.x - word!.x)).toBeLessThan(8); expect(Math.abs(mark!.width - word!.width)).toBeLessThan(14); expect(Math.abs(mark!.y + mark!.height / 2 - word!.y - word!.height / 2)).toBeLessThan(10);
  });
  const panel = s.getByRole("complementary", { name: "Details" });
  await test.step("11-12 clicking it shows the right questions, years, marks and numbers", async () => {
    await s.locator("[data-topic=Paging]").first().click(); const d = await get(s.request, `/topics/${topicId}`); await expect(panel.getByText(`${d.stat.papers} of ${d.stat.eligiblePapers}`, { exact: true })).toBeVisible();
    await expect(panel.getByRole("link", { name: "ETE 2023-24, Q1(a)" })).toBeVisible(); await expect(panel.getByRole("link", { name: "ETE 2024-25, Q1(a)" })).toBeVisible(); await expect(panel.getByRole("listitem").filter({ hasText: "ETE 2023-24, Q1(a)" })).toContainText("5 marks");
  });
  await test.step("13-14 a question opens the original paper at the correct page", async () => {
    await panel.getByRole("link", { name: "ETE 2023-24, Q1(a)" }).click(); await expect(s).toHaveURL(/page=1&q=/); await expect(s.getByRole("button", { name: "Open Q1(a)" })).toHaveAttribute("data-on", "true"); await expect(panel.getByText("Explain paging with a neat diagram.").first()).toBeVisible();
    await panel.getByRole("link", { name: /^Paging.*5/ }).click(); await expect(s).toHaveURL(new RegExp(`${lecture}\\?page=5`));
  });
  await test.step("15-16 the tutor answers in Hinglish with citations that open", async () => {
    await panel.getByRole("group", { name: "Panel" }).getByRole("button", { name: "Ask AI" }).click(); await panel.getByLabel("Your question").fill("Paging ko simple Hinglish mein samjhao"); await panel.getByRole("button", { name: "Send" }).click(); await expect(panel.getByText("Important points (lecture se)")).toBeVisible(); await expect(panel.getByText("Paging divides logical memory into fixed size pages").first()).toBeVisible();
    const c = (await get(s.request, "/ai/conversations"))[0], m = (await get(s.request, `/ai/conversations/${c.id}`)).messages.at(-1); expect(m.citations.length).toBeGreaterThan(0); for (const x of m.citations) { const pg = await get(s.request, `/documents/${x.resourceId}/pages`); expect(pg.some((y: any) => y.number === x.page)).toBe(true); }
    await panel.getByRole("link", { name: /^Source \d+/ }).first().click(); await expect(s.locator("canvas").first()).toBeVisible();
  });
  await test.step("17-18 completing the topic raises coverage and survives a refresh", async () => {
    const before = (await get(s.request, "/subjects")).find((x: any) => x.id === os).coverage; await s.goto(`/read/${lecture}?page=5`); await s.locator("[data-topic=Paging]").first().click(); await panel.getByLabel("Your progress").selectOption("UNDERSTOOD"); await expect(s.getByText(/Historical coverage is now/)).toBeVisible();
    await s.reload(); await s.locator("[data-topic=Paging]").first().click(); await expect(panel.getByLabel("Your progress")).toHaveValue("UNDERSTOOD"); const after = (await get(s.request, "/subjects")).find((x: any) => x.id === os).coverage; expect(after).toBeGreaterThan(before); await s.goto("/subjects"); await expect(s.getByText(`${after}% historical coverage`)).toBeVisible();
  });
  await test.step("19 a duplicate paper does not change frequencies", async () => {
    const st = async () => { const x = await get(a.request, `/subjects/${os}/analytics`); return x.topics.map((t: any) => [t.name, t.papers, t.occurrences, t.totalMarks]); }, before = await st(); await upload(a, ["ETE_2023-24_reupload.pdf"], "Previous year paper"); await settle(a.request); expect(await st()).toEqual(before); await a.goto("/materials"); await expect(a.getByText("Duplicate paper")).toBeVisible();
  });
  await test.step("20 replacing the lecture regenerates its marks", async () => {
    const old = (await get(a.request, `/documents/${lecture}/annotations`)).annotations.map((x: any) => x.id); await a.goto("/materials"); await row(a, "CSC2201 Lecture 07 Memory Management").getByRole("button", { name: /^Replace/ }).click(); await a.getByRole("dialog").locator("input[type=file]").setInputFiles(fx("Lecture_07_Memory_Management_v2.pptx")); await a.getByRole("dialog").getByRole("button", { name: "Upload" }).click(); await expect(a.getByRole("dialog")).toBeHidden(); await settle(a.request);
    const now = (await get(a.request, `/documents/${lecture}/annotations`)).annotations; expect(now.length).toBeGreaterThan(0); expect(now.some((x: any) => old.includes(x.id))).toBe(false); await s.goto(`/read/${lecture}`); await expect(s.getByText(/version 2/)).toBeVisible();
  });
});

test("private uploads stay private, and a student cannot open admin pages", async ({ browser }) => {
  const mk = async (n: string) => { const p = await (await browser.newContext()).newPage(); await p.request.post("/api/v1/auth/register", { data: { name: n, email: `${n}@e2e.test`, password: PASS, invite: "e2e-invite-code" } }); return p; }, x = await mk("xavi"), y = await mk("yara");
  await x.goto("/materials"); await x.getByLabel("Subject", { exact: true }).selectOption({ label: "CSC2201 Operating Systems" }); await x.getByRole("button", { name: "Upload", exact: true }).first().click(); await x.getByRole("dialog").locator("input[type=file]").setInputFiles(fx("Lecture_09_File_and_Disk.pptx")); await x.getByRole("dialog").getByRole("button", { name: "Upload" }).click(); const link = x.getByRole("link", { name: "CSC2201 Lecture 09 File and Disk", exact: true }); await expect(link).toBeVisible({ timeout: 30_000 }); const url = (await link.getAttribute("href"))!;
  await y.goto(url); await expect(y.getByRole("alert")).toBeVisible(); await y.goto("/admin"); await expect(y.getByText("This page does not exist")).toBeVisible();
});

test("phone: details open in a bottom sheet, swipe turns the page, theme persists", async ({ browser }) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }), p = await c.newPage(); await login(p, "admin@e2e.test", "e2e-admin-password"); await p.goto("/reader"); await p.getByRole("link", { name: /^\d+ Paging/ }).first().click(); await expect(p).toHaveURL(/page=\d+/); const n = Number(new URL(p.url()).searchParams.get("page")); await p.locator("[data-topic=Paging]").first().click(); await expect(p.getByRole("dialog", { name: "Details" }).getByText("Past questions", { exact: false })).toBeVisible(); await p.getByRole("button", { name: "Close" }).click();
  await p.locator("[data-page] canvas").evaluate((el) => { const t = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 }); el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [t(320)], changedTouches: [t(320)] })); el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [t(100)] })); }); await expect(p).toHaveURL(new RegExp(`page=${n + 1}`));
  await p.goto("/"); await p.getByRole("button", { name: "Use dark theme" }).click(); await p.reload(); await expect(p.locator("html")).toHaveClass(/dark/);
});
