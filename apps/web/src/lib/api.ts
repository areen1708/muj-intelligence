import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "./store.ts";

export class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
export async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ data: T; meta?: any }> {
  const form = body instanceof FormData;
  let r: Response;
  try { r = await fetch(`/api/v1${path}`, { method, credentials: "same-origin", headers: body && !form ? { "content-type": "application/json" } : {}, body: body ? (form ? body : JSON.stringify(body)) : undefined }); }
  catch { throw new ApiError(0, "OFFLINE", "The server cannot be reached. Check that it is running."); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, j?.error?.code ?? "ERROR", j?.error?.message ?? `The server answered ${r.status}`);
  return j;
}
export const api = { get: async <T = any>(p: string) => (await call<T>("GET", p)).data, post: async <T = any>(p: string, b: unknown = {}) => (await call<T>("POST", p, b)).data, put: async <T = any>(p: string, b: unknown) => (await call<T>("PUT", p, b)).data, patch: async <T = any>(p: string, b: unknown) => (await call<T>("PATCH", p, b)).data, del: async <T = any>(p: string, b?: unknown) => (await call<T>("DELETE", p, b)).data };
export const qs = (o: Record<string, any>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)) u.set(k, String(v)); const s = u.toString(); return s ? `?${s}` : ""; };

/** Papers may finish processing while a page is open. Pages in a hidden tab do not poll. */
export const FRESH = 15_000;
type Opt = { enabled?: boolean; every?: number | false | ((d: any) => number | false); keep?: boolean };
export const useGet = <T = any>(path: string | null, o: Opt = {}) => useQuery<T>({ queryKey: [path], queryFn: () => api.get<T>(path!), enabled: !!path && o.enabled !== false, refetchInterval: typeof o.every === "function" ? (q) => (o.every as any)(q.state.data) : o.every, placeholderData: o.keep ? (p: any) => p : undefined });
export const usePaged = <T = any>(path: string | null, every: number | false = false) => useQuery<{ data: T[]; meta: { total: number; page: number; pageSize: number } }>({ queryKey: ["paged", path], queryFn: () => call<T[]>("GET", path!) as any, enabled: !!path, refetchInterval: every, placeholderData: (p: any) => p });
/** Keys are URLs, so everything under a prefix is refreshed at once. */
export const refresh = (c: QueryClient, ...prefixes: string[]) => c.invalidateQueries({ predicate: (q) => q.queryKey.some((k) => typeof k === "string" && prefixes.some((p) => k.startsWith(p))) });
export function useSend<V = any, R = any>(fn: (v: V) => Promise<R>, o: { refresh?: string[]; ok?: string | ((r: R) => string | undefined); done?: (r: R, v: V) => void } = {}) {
  const c = useQueryClient();
  return useMutation<R, Error, V>({ mutationFn: fn, onSuccess: async (r, v) => { const m = typeof o.ok === "function" ? o.ok(r) : o.ok; if (m) toast(m); if (o.refresh) void refresh(c, ...o.refresh); o.done?.(r, v); }, onError: (e) => toast(e.message, true) });
}
/** Subject data that changes when progress or documents change. */
export const LIVE = ["/subjects", "/topics", "/progress", "/home", "/documents"];
/** Switch account: drop everything cached for the previous user, then publish the new session to the running app. */
export function setSession(c: QueryClient, user: unknown) { c.removeQueries({ predicate: (q) => q.queryKey[0] !== "/auth/me" }); c.setQueryData(["/auth/me"], user); }
