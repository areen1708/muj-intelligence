import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TopicPanel } from "../src/components/cards.tsx";
import { Markdown } from "../src/components/Markdown.tsx";
import { TierBadge } from "../src/components/ui.tsx";
import { Auth } from "../src/pages/Auth.tsx";
import { Heatmap, mostAsked, TopicTable } from "../src/pages/Intelligence.tsx";
import { useGet } from "../src/lib/api.ts";

const calls: { method: string; url: string; body: any }[] = [];
function serve(routes: Record<string, any>) { calls.length = 0; vi.stubGlobal("fetch", vi.fn(async (url: string, o: any = {}) => { const m = o.method ?? "GET", u = url.replace("/api/v1", ""); calls.push({ method: m, url: u, body: o.body && JSON.parse(o.body) }); const r = routes[`${m} ${u}`] ?? { status: 404, error: { code: "NOT_FOUND", message: `no stub for ${m} ${u}` } }; return new Response(JSON.stringify(r.status ? { error: r.error } : { data: r }), { status: r.status ?? 200 }); })); }
const show = (el: any) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>);
const stat = { topicId: "t", score: 83, tier: "VERY_HIGH", papers: 3, eligiblePapers: 4, occurrences: 5, avgMarksPerOccurrence: 7.2, maxMarks: 10, lastAppeared: "ETE 2024-25", repeatedPatterns: 1, totalMarks: 31, trend: "STEADY", reasons: ["Present in 3 of 4 eligible papers."], components: [{ key: "frequency", label: "Frequency", value: 75, effectiveWeight: 30 }] };

it("tiers carry text, not only colour", () => { render(<TierBadge tier="CRITICAL" score={90} short />); expect(screen.getByText(/critical/i)).toBeInTheDocument(); expect(screen.getByText("90")).toBeInTheDocument(); });

describe("tutor text", () => {
  it("links known citations to the page and leaves unknown ones as text", () => { show(<Markdown text={"Paging uses frames [1] and [9]."} cites={[{ marker: 1, label: "Lecture 7, Slide 5", resourceId: "r1", page: 5 }]} />); expect(screen.getByRole("link", { name: /Lecture 7, Slide 5/ })).toHaveAttribute("href", "/read/r1?page=5"); expect(screen.getByText(/\[9\]/)).toBeInTheDocument(); });
  it("never renders HTML, images or script links from a document", () => { const { container } = show(<Markdown text={'<img src=x onerror=alert(1)> ![x](http://evil.test/a.png) [go](javascript:alert(1))'} />); expect(container.querySelector("img,script")).toBeNull(); expect(container.querySelector('a[href^="javascript"]')).toBeNull(); });
});

it("heatmap cells open the questions behind them", async () => { const pick = vi.fn(), h = { exams: [{ id: "e", label: "ETE 2024-25" }, { id: "f", label: "MTE 2024-25" }], rows: [{ topicId: "t", name: "Paging", cells: [{ examId: "e", marks: 6, questions: 1 }, { examId: "f", marks: 0, questions: 0 }] }] }; render(<Heatmap h={h} onCell={pick} />); await userEvent.click(screen.getByRole("button", { name: "Paging, ETE 2024-25: 6 marks, 1 question" })); expect(pick).toHaveBeenCalledWith(h.rows[0], h.rows[0].cells[0], h.exams[0]); expect(screen.getAllByRole("button")).toHaveLength(1); });

it("topic panel shows the history and saves progress", async () => {
  serve({ "GET /topics/t": { id: "t", name: "Paging", module: { number: 4, title: "Memory" }, legacy: false, stat, progress: null, prerequisites: [], slides: [], coursework: [], questions: [{ id: "q", text: "Explain paging.", label: "Q1(a)", page: 1, marks: 5, resourceId: "r", resource: { id: "r", title: "ETE" }, examination: { examType: "ETE", academicYear: "2023-24" }, topics: [{ id: "t", name: "Paging" }] }] }, "PATCH /progress/t": { coverage: 17.4 } });
  show(<TopicPanel id="t" />); expect(await screen.findByText("3 of 4")).toBeInTheDocument(); expect(screen.getByRole("link", { name: /ETE 2023-24, Q1\(a\)/ })).toHaveAttribute("href", "/read/r?page=1&q=q"); expect(screen.queryByText("No topic matched")).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText("Your progress"), "MASTERED"); await waitFor(() => expect(calls).toContainEqual({ method: "PATCH", url: "/progress/t", body: { state: "MASTERED" } }));
});

it("topic table ranks asked topics and hides unasked ones until requested", async () => { const row = (id: string, name: string, s: object) => ({ id, name, aliases: [], module: { number: 1 }, progress: null, stat: { ...stat, topicId: id, ...s } }); serve({ "GET /subjects/s/topics": [row("a", "Low", { score: 20 }), row("b", "Top", { score: 90 }), row("c", "Never", { papers: 0, score: 0 })] }); show(<TopicTable subjectId="s" />); await screen.findByText("Top"); expect(within(screen.getAllByRole("row")[1]).getByText("Top")).toBeInTheDocument(); expect(screen.queryByText("Never")).toBeNull(); await userEvent.click(screen.getByText("Show all 3 topics")); expect(screen.getByText("Never")).toBeInTheDocument(); });

function Session() { const me = useGet("/auth/me"); return me.isPending ? null : me.data ? <p>in as {me.data.name}</p> : <Auth />; }
it("signing in reaches the running app, and errors are announced", async () => {
  serve({ "GET /auth/me": null as any, "POST /auth/login": { status: 401, error: { code: "BAD_CREDENTIALS", message: "Email or password is wrong" } } });
  vi.stubGlobal("fetch", ((f) => async (u: string, o: any) => (u.endsWith("/auth/me") ? new Response(JSON.stringify({ data: null })) : f(u, o)))(fetch as any)); show(<Session />);
  await userEvent.type(await screen.findByLabelText("Email"), "a@b.test"); await userEvent.type(screen.getByLabelText("Password"), "x"); await userEvent.click(screen.getByRole("button", { name: "Sign in" })); expect(await screen.findByRole("alert")).toHaveTextContent("wrong");
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: { name: "Asha" } }))); await userEvent.click(screen.getByRole("button", { name: "Sign in" })); expect(await screen.findByText("in as Asha")).toBeInTheDocument();
});

it("lists a topic or its subtopics as most asked, never both and never neither", () => {
  const t = (topicId: string, totalMarks: number, parentId: string | null = null, papers = 1) => ({ topicId, parentId, papers, totalMarks });
  // TCP was mostly asked directly; routing only through its subtopic; NAT belongs to a topic that was never asked.
  expect(mostAsked([t("tcp", 140), t("window", 30, "tcp"), t("congestion", 30, "tcp"), t("routing", 61), t("distance", 58, "routing"), t("addressing", 0, null, 0), t("nat", 5, "addressing")]).map((x) => x.topicId)).toEqual(["tcp", "distance", "nat"]);
});
