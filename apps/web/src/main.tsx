import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode, Suspense, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import "./index.css";
import { ApiError, useGet } from "./lib/api.ts";
import { Shell } from "./components/Shell.tsx";
import { Empty, Failed, Skeleton } from "./components/ui.tsx";
import { Auth } from "./pages/Auth.tsx";
import { Home } from "./pages/Home.tsx";
import { Legal } from "./pages/Legal.tsx";

const pg = (f: () => Promise<any>, n: string) => lazy<ComponentType<any>>(() => f().then((m) => ({ default: m[n] })));
const lib = () => import("./pages/Library.tsx"), study = () => import("./pages/Study.tsx");
const Subjects = pg(lib, "Subjects"), Subject = pg(lib, "Subject"), Materials = pg(lib, "MaterialsPage"), Pyqs = pg(lib, "PyqPage"), QuestionPage = pg(lib, "QuestionPage"), ReaderIndex = pg(lib, "ReaderIndex"), Bookmarks = pg(lib, "Bookmarks");
const Intelligence = pg(() => import("./pages/Intelligence.tsx"), "IntelligencePage"), Reader = pg(() => import("./pages/Reader.tsx"), "Reader"), Tutor = pg(() => import("./pages/Tutor.tsx"), "TutorPage"), Planner = pg(() => import("./pages/Planner.tsx"), "Planner");
const Mocks = pg(() => import("./pages/Mocks.tsx"), "Mocks"), Mock = pg(() => import("./pages/Mocks.tsx"), "Mock"), Flashcards = pg(study, "Flashcards"), Notes = pg(study, "Notes"), Note = pg(study, "Note"), Progress = pg(study, "Progress"), Settings = pg(study, "Settings"), Admin = pg(() => import("./pages/Admin.tsx"), "Admin");

function App() {
  const me = useGet("/auth/me");
  if (location.pathname === "/privacy") return <Legal />; // readable without an account
  if (me.isPending) return <div className="p-8"><Skeleton /></div>;
  if (me.error) return <div className="mx-auto max-w-lg p-8"><Failed error={me.error} retry={() => void me.refetch()} /></div>;
  if (!me.data) return <Auth />;
  return <Suspense fallback={<div className="p-8"><Skeleton /></div>}><Routes>
    <Route path="/read/:id" element={<Reader me={me.data} />} />
    <Route element={<Shell me={me.data} />}>
      <Route index element={<Home me={me.data} />} /><Route path="subjects" element={<Subjects />} /><Route path="subjects/:id/:tab?" element={<Subject me={me.data} />} /><Route path="materials" element={<Materials me={me.data} />} /><Route path="pyqs" element={<Pyqs />} /><Route path="questions/:id" element={<QuestionPage />} />
      <Route path="intelligence" element={<Intelligence />} /><Route path="reader" element={<ReaderIndex />} /><Route path="tutor" element={<Tutor me={me.data} />} /><Route path="planner" element={<Planner />} /><Route path="mocks" element={<Mocks />} /><Route path="mocks/:id" element={<Mock />} />
      <Route path="flashcards" element={<Flashcards />} /><Route path="notes" element={<Notes />} /><Route path="notes/:id" element={<Note />} /><Route path="bookmarks" element={<Bookmarks />} /><Route path="progress" element={<Progress />} /><Route path="settings" element={<Settings me={me.data} />} />
      {["REVIEWER", "ADMIN"].includes(me.data.role) && <Route path="admin/:tab?" element={<Admin me={me.data} />} />}
      <Route path="login" element={<Navigate to="/" replace />} /><Route path="*" element={<Empty title="This page does not exist">Use the menu to find what you need.</Empty>} />
    </Route></Routes></Suspense>;
}
const client: QueryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 20_000, retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2 } } });
client.getQueryCache().subscribe((ev) => { if (ev.type === "updated" && ev.action.type === "error" && (ev.action.error as any)?.status === 401) client.setQueryData(["/auth/me"], null); }); // an expired session returns to sign-in
createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={client}><BrowserRouter><App /></BrowserRouter></QueryClientProvider></StrictMode>);
