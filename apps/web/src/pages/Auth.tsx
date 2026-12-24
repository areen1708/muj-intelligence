import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, setSession, useGet } from "../lib/api.ts";
import { Button, Field, Input, useTitle } from "../components/ui.tsx";
export function Auth() {
  const c = useQueryClient(), nav = useNavigate(), [reg, setReg] = useState(false), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [needCode, setNeedCode] = useState(false); const invite = useGet("/auth/signup").data?.inviteRequired; useTitle(reg ? "Create account" : "Sign in");
  return <main className="grid min-h-dvh place-items-center p-4"><form className="enter w-full max-w-sm space-y-4 rounded-2xl border bg-raise p-6 shadow-card sm:p-8" onSubmit={async (e) => { e.preventDefault(); setErr(""); setBusy(true); const f = Object.fromEntries(new FormData(e.currentTarget)); try { const u = await api.post(`/auth/${reg ? "register" : "login"}`, f); setSession(c, u); if (location.pathname === "/login") nav("/"); } catch (x: any) { if (x.code === "CODE_REQUIRED") setNeedCode(true); else setErr(x.message); } finally { setBusy(false); } }}>
    <div className="space-y-1.5 pb-2"><img src="/icon.svg" alt="" className="mb-4 size-9" /><h1>{reg ? "Create your account" : "Sign in to MUJ Intelligence"}</h1><p className="text-sm text-sub">Exam preparation for B.Tech CSE, Semester 4. An independent student project, not run by MUJ.</p></div>
    {reg && <Field label="Name"><Input name="name" autoComplete="name" required maxLength={80} /></Field>}
    <Field label="Email"><Input name="email" type={reg ? "email" : "text"} autoComplete={reg ? "email" : "username"} autoCapitalize="none" spellCheck={false} required /></Field>
    <Field label="Password" hint={reg ? "At least 10 characters" : undefined}><Input name="password" type="password" autoComplete={reg ? "new-password" : "current-password"} minLength={reg ? 10 : undefined} required /></Field>
    {reg && invite && <Field label="Invite code" hint="From the person who invited you"><Input name="invite" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>}
    {!reg && needCode && <Field label="6-digit code" hint="From your authenticator app"><Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} autoFocus required /></Field>}
    {err && <p role="alert" className="text-sm text-bad">{err}</p>}
    <Button type="submit" kind="primary" className="w-full" busy={busy}>{reg ? "Create account" : "Sign in"}</Button>
    <p className="text-center text-sm text-sub">{reg ? "Already registered?" : "New here?"} <button type="button" className="font-medium text-ink underline underline-offset-3" onClick={() => { setReg(!reg); setErr(""); }}>{reg ? "Sign in" : "Create an account"}</button></p>
    <p className="text-center text-xs text-faint"><a href="/privacy" className="underline underline-offset-3">Privacy and terms</a></p>
  </form></main>;
}
