import { useState } from "react";
import { Link } from "react-router-dom";
import { api, useSend } from "../lib/api.ts";
import { Area, Button } from "./ui.tsx";
export function EvalResult({ e, marks }: { e: any; marks: number }) {
  return <div className="space-y-2 text-sm"><p><span className="num text-2xl font-semibold">{e.score ?? "–"}</span><span className="text-sub"> / {marks} estimated</span></p>
    {e.covered?.length > 0 && <div><p className="font-medium text-good">Covered</p><ul className="list-disc pl-5">{e.covered.map((x: string) => <li key={x}>{x}</li>)}</ul></div>}
    {e.missing?.length > 0 && <div><p className="font-medium text-bad">Missing or unclear</p><ul className="list-disc pl-5">{e.missing.map((x: string) => <li key={x}>{x}</li>)}</ul></div>}
    {e.feedback?.map((x: string) => <p key={x}>{x}</p>)}{e.isCode && <p>{e.isCode}</p>}
    {e.readText && <details><summary className="cursor-pointer text-sub">Text read from your file ({Math.round(e.readFrom.confidence * 100)}% confidence)</summary><pre className="mt-1 rounded bg-mute p-2 text-xs whitespace-pre-wrap">{e.readText}</pre></details>}
    {e.sources?.length > 0 && <p className="text-xs text-sub">Compared with {e.sources.map((s: any, i: number) => <span key={s.label}>{i > 0 && ", "}<Link className="underline" to={`/read/${s.resourceId}?page=${s.page}`}>{s.label}</Link></span>)}</p>}
    <p className="text-xs text-sub">{e.label}</p></div>;
}
export function Evaluate({ questionId, marks }: { questionId: string; marks: number | null }) {
  const [text, setText] = useState(""), [file, setFile] = useState<File | null>(null);
  const m = useSend(() => { const f = new FormData(); f.set("questionId", questionId); f.set("answer", text); if (file) f.set("file", file); return api.post("/answers/evaluate", f); }, { refresh: ["/home", "/progress"] });
  return <div className="space-y-3 rounded-md border p-3"><label className="block space-y-1"><span className="text-[13px] font-medium">Your answer</span><Area value={text} onChange={(e) => setText(e.target.value)} placeholder="Type your answer, or paste code" /></label>
    <div className="flex flex-wrap items-center gap-2"><input type="file" aria-label="Photo or PDF of your answer" accept=".pdf,.png,.jpg,.jpeg,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="flex-1 text-xs" /><Button kind="primary" small busy={m.isPending} disabled={!text.trim() && !file} onClick={() => m.mutate(null)}>Estimate marks</Button></div>
    {m.data && <EvalResult e={m.data} marks={m.data.maxScore ?? marks ?? 5} />}</div>;
}
