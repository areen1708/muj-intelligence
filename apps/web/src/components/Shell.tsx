import { BarChart3, Bell, Bookmark, BookOpen, CalendarClock, ClipboardList, FileQuestion, FolderOpen, Home, Layers, LogOut, Menu, MessageCircle, Moon, NotebookPen, Search, Settings, Shield, Sun, Target, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api, qs, setSession, useGet } from "../lib/api.ts";
import { useApp } from "../lib/store.ts";
import { Drawer, qWhere } from "./cards.tsx";
import { btn, cx, fmtDate, IconBtn } from "./ui.tsx";

const NAV: [string, string, any][] = [["/", "Home", Home], ["/subjects", "My Subjects", Layers], ["/materials", "Study Materials", FolderOpen], ["/pyqs", "PYQ Explorer", FileQuestion], ["/intelligence", "Exam Intelligence", BarChart3], ["/reader", "Smart Reader", BookOpen], ["/tutor", "AI Tutor", MessageCircle], ["/planner", "Study Planner", CalendarClock], ["/mocks", "Mock Tests", ClipboardList], ["/flashcards", "Flashcards", Layers], ["/notes", "My Notes", NotebookPen], ["/bookmarks", "Bookmarks", Bookmark], ["/progress", "Progress", Target], ["/settings", "Settings", Settings]];
export const useSubjects = () => useGet<any[]>("/subjects");
/** The subject every page works on. Falls back to one with papers, then to the first one. */
export function useSubject() {
  const { data } = useSubjects(), { subjectId, setSubject } = useApp(), mine = data?.filter((s) => s.enrolled) ?? [], list = mine.length ? mine : data ?? [];
  return { list, all: data, subject: data?.find((s) => s.id === subjectId) ?? list.find((s) => s.papers > 0) ?? list[0], setSubject };
}
export function SubjectSelect({ className }: { className?: string }) { const { list, subject, setSubject } = useSubject(); return <select aria-label="Subject" value={subject?.id ?? ""} onChange={(e) => setSubject(e.target.value)} className={cx("h-9 max-w-64 truncate rounded-md border bg-raise px-2 text-sm font-medium", className)}>{!list.some((s) => s.id === subject?.id) && subject && <option value={subject.id}>{subject.name}</option>}{list.map((s) => <option key={s.id} value={s.id}>{s.codeConfirmed ? `${s.code} ` : ""}{s.name}</option>)}</select>; }

export function Shell({ me }: { me: any }) {
  const [menu, setMenu] = useState(false), [bell, setBell] = useState(false), { dark, toggleTheme, palette, setPalette, toasts } = useApp(), loc = useLocation(), nav = useNavigate(), c = useQueryClient(), home = useGet("/home");
  useEffect(() => { setMenu(false); setBell(false); useApp.setState({ drawer: null }); document.querySelector("main")?.scrollTo(0, 0); }, [loc.pathname]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette(true); } }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [setPalette]);
  const notes = useMemo(() => { const h = home.data; if (!h) return []; const soon = h.exams.filter((e: any) => +new Date(e.startsAt) - Date.now() < 7 * 864e5); return [...soon.map((e: any) => ({ to: "/planner", text: `${e.subject.name} ${e.examType} on ${fmtDate(e.startsAt, true)}` })), ...(h.dueCards ? [{ to: "/flashcards", text: `${h.dueCards} flashcard${h.dueCards > 1 ? "s" : ""} due for review` }] : []), ...h.staleTopics.slice(0, 3).map((t: any) => ({ to: "/progress", text: `Revise ${t.name}` }))]; }, [home.data]);
  const links = [...NAV, ...(["REVIEWER", "ADMIN"].includes(me.role) ? [["/admin", "Admin", Shield] as [string, string, any]] : [])];
  return <div className="flex h-dvh">
    <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-raise focus:p-2">Skip to content</a>
    {menu && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setMenu(false)} />}
    <aside className={cx("fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r bg-side transition-transform lg:static lg:visible lg:translate-x-0", menu ? "translate-x-0" : "invisible -translate-x-full")}>
      <div className="flex h-14 items-center gap-2.5 px-4"><img src="/icon.svg" alt="" className="size-6" /><Link to="/" className="flex-1 font-semibold tracking-tight">MUJ Intelligence</Link><IconBtn label="Close menu" className="lg:hidden" onClick={() => setMenu(false)}><X size={17} /></IconBtn></div>
      <p className="px-4 pb-2 text-xs text-sub">B.Tech CSE, Semester 4</p>
      <nav aria-label="Main" className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">{links.map(([to, l, I]) => <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => cx("flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm", isActive ? "bg-raise font-semibold shadow-sm" : "text-sub hover:text-ink")}><I size={16} aria-hidden />{l}</NavLink>)}</nav>
      <div className="flex items-center gap-2 border-t p-3"><div className="flex-1 text-sm"><p className="truncate font-medium">{me.name}</p><p className="text-xs text-sub">{me.role === "STUDENT" ? "Student" : me.role.charAt(0) + me.role.slice(1).toLowerCase()}</p></div><IconBtn label="Sign out" onClick={async () => { await api.post("/auth/logout"); setSession(c, null); nav("/login"); }}><LogOut size={16} /></IconBtn></div>
    </aside>
    <div className="flex flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 lg:px-5"><IconBtn label="Open menu" className="lg:hidden" onClick={() => setMenu(true)}><Menu size={19} /></IconBtn><SubjectSelect className="flex-1 sm:flex-none" /><div className="hidden flex-1 sm:block" />
        <button type="button" aria-label="Search" onClick={() => setPalette(true)} className={cx(btn("plain"), "text-sub sm:w-60 sm:justify-start")}><Search size={15} /><span className="hidden flex-1 text-left font-normal sm:block">Search or jump to</span><kbd className="hidden text-xs sm:block">Ctrl K</kbd></button>
        <div className="relative"><IconBtn label={`Notifications (${notes.length})`} aria-expanded={bell} onClick={() => setBell(!bell)}><Bell size={17} />{notes.length > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-[var(--t2)]" />}</IconBtn>{bell && <div className="absolute right-0 z-20 mt-1 w-72 rounded-lg border bg-raise p-1.5 shadow-lg">{notes.length ? notes.map((n) => <Link key={n.text} to={n.to} className="block rounded px-2.5 py-2 text-sm hover:bg-mute">{n.text}</Link>) : <p className="p-3 text-sm text-sub">Nothing needs your attention.</p>}</div>}</div>
        <IconBtn label={dark ? "Use light theme" : "Use dark theme"} onClick={toggleTheme}>{dark ? <Sun size={17} /> : <Moon size={17} />}</IconBtn></header>
      <main id="main" tabIndex={-1} className="flex-1 overflow-y-auto outline-none"><div className="mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8"><Outlet /></div></main>
    </div>
    <Drawer />{palette && <Palette links={links} onClose={() => setPalette(false)} />}<Toasts items={toasts} />
  </div>;
}
export const Toasts = ({ items }: { items: any[] }) => <div aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-4 z-50 flex flex-col items-center gap-2">{items.map((t) => <div key={t.id} role={t.bad ? "alert" : "status"} className={cx("max-w-md rounded-md px-3.5 py-2 text-sm font-medium shadow-lg", t.bad ? "bg-bad text-bg" : "bg-ink text-bg")}>{t.text}</div>)}</div>;

type Item = { key: string; label: string; sub?: string; go: () => void };
function Palette({ links, onClose }: { links: [string, string, any][]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), [q, setQ] = useState(""), [d, setD] = useState(""), [i, setI] = useState(0), nav = useNavigate(), { open } = useApp();
  useEffect(() => { ref.current?.showModal?.(); }, []); useEffect(() => { const t = setTimeout(() => setD(q.trim()), 180); return () => clearTimeout(t); }, [q]);
  const r = useGet(d.length > 1 ? `/search${qs({ q: d })}` : null, { keep: true }), to = (p: string) => () => nav(p), groups: [string, Item[]][] = [];
  const pages = links.filter(([, l]) => l.toLowerCase().includes(q.toLowerCase())).map(([p, l]) => ({ key: p, label: l, go: to(p) }));
  if (d.length > 1 && r.data) {
    groups.push(["Topics", r.data.topics.map((t: any) => ({ key: "t" + t.id, label: t.name, sub: t.code, go: () => open({ kind: "topic", id: t.id }) }))], ["Questions", r.data.questions.slice(0, 7).map((x: any) => ({ key: "q" + x.id, label: x.text, sub: `${qWhere(x)}${x.marks ? `, ${x.marks} marks` : ""}`, go: () => open({ kind: "question", id: x.id }) }))], ["Slides and pages", r.data.pages.map((p: any) => ({ key: "p" + p.pageId, label: p.title ?? p.snippet, sub: `${p.document}, ${p.page}`, go: to(`/read/${p.resourceId}?page=${p.page}`) }))], ["Documents", r.data.documents.map((x: any) => ({ key: "d" + x.id, label: x.title, sub: x.subject.code, go: to(`/read/${x.id}`) }))]);
    if (d.length > 3) groups.push(["Ask", [{ key: "ask", label: `Ask the tutor: ${d}`, go: to(`/tutor?ask=${encodeURIComponent(d)}`) }]]);
  }
  groups.push([q ? "Go to" : "Pages", pages]); const flat = groups.flatMap((g) => g[1]), at = Math.min(i, Math.max(0, flat.length - 1)), run = (x?: Item) => { if (x) { onClose(); x.go(); } };
  const u = r.data?.understood, hints = d.length > 1 && u ? [u.subject?.name, u.marks && `${u.marks} marks`, u.numerical && "numericals", u.years?.join(", "), u.examType, u.source && { EXAM: "past papers", ASSIGNMENT: "assignments", TUTORIAL: "tutorials" }[u.source as string], u.repeated && "repeated"].filter(Boolean) : [];
  return <dialog ref={ref} aria-label="Search" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }} className="mx-auto mt-[9vh] w-[min(620px,calc(100vw-20px))] max-w-none rounded-lg border bg-raise p-0 text-ink shadow-2xl backdrop:bg-black/40">
    <input autoFocus role="combobox" aria-expanded aria-controls="results" aria-activedescendant={flat[at] && `r-${at}`} value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(flat.length - 1, at + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(0, at - 1)); } else if (e.key === "Enter") run(flat[at]); }} placeholder='Try "paging 5 marks" or "os numericals"' className="h-13 w-full border-b bg-transparent px-4 text-base outline-none" />
    {hints.length > 0 && <p className="border-b px-4 py-1.5 text-xs text-sub">Filtering by {hints.join(", ")}</p>}
    <div id="results" role="listbox" className="max-h-[60vh] overflow-y-auto p-1.5">{r.error && <p className="p-3 text-sm text-bad">{r.error.message}</p>}{groups.filter((g) => g[1].length).map(([g, items]) => <div key={g} role="group" aria-label={g}><p className="px-2.5 pt-2 pb-1 text-xs text-sub">{g}</p>{items.map((x) => { const n = flat.indexOf(x); return <div key={x.key} id={`r-${n}`} role="option" aria-selected={n === at} onMouseMove={() => setI(n)} onClick={() => run(x)} className={cx("cursor-pointer rounded px-2.5 py-1.5 text-sm", n === at && "bg-mute")}><p className="truncate">{x.label}</p>{x.sub && <p className="truncate text-xs text-sub">{x.sub}</p>}</div>; })}</div>)}{!flat.length && !r.isFetching && <p className="p-4 text-sm text-sub">No results. Try another word, or fewer filters.</p>}</div>
  </dialog>;
}
