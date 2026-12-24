/** Interchangeable LLM providers. Everything else in the app keeps working when this returns null / throws. */
import { cfg } from "../config.ts";
import { db } from "../lib/db.ts";
import { HttpError } from "../lib/errors.ts";

export interface LlmRequest { system: string; messages: { role: "user" | "assistant"; content: string }[]; maxTokens?: number }
interface LlmReply { text: string; inputTokens: number; outputTokens: number }
interface Provider { name: string; model: string; local: boolean; chat(r: LlmRequest): Promise<LlmReply> }

async function call(url: string, headers: Record<string, string>, body: object) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(isLocal(url) ? 240_000 : 60_000) });
  if (!r.ok) throw new Error(`Provider answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json() as any;
}
const isLocal = (u: string) => ["localhost", "127.0.0.1", "[::1]", "host.docker.internal", "ollama"].includes(new URL(u).hostname);

export function provider(): Provider | null {
  const { LLM_PROVIDER: p, LLM_MODEL: model } = cfg;
  if (p === "none") return null;
  if (!model) throw new HttpError(503, "LLM_NOT_CONFIGURED", "LLM_PROVIDER is set but LLM_MODEL is empty");
  if (p === "gemini") return { name: p, model, local: false, async chat(r) {
    const j = await call(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": cfg.GEMINI_API_KEY ?? "" }, {
      systemInstruction: { parts: [{ text: r.system }] }, contents: r.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: r.maxTokens ?? 1500, temperature: .3 } });
    return { text: j.candidates?.[0]?.content?.parts?.map((x: any) => x.text ?? "").join("") ?? "", inputTokens: j.usageMetadata?.promptTokenCount ?? 0, outputTokens: j.usageMetadata?.candidatesTokenCount ?? 0 };
  } };
  if (p === "openai") return { name: p, model, local: isLocal(cfg.OPENAI_BASE_URL), async chat(r) {
    const j = await call(`${cfg.OPENAI_BASE_URL.replace(/\/$/, "")}/chat/completions`, cfg.OPENAI_API_KEY ? { authorization: `Bearer ${cfg.OPENAI_API_KEY}` } : {}, {
      model, messages: [{ role: "system", content: r.system }, ...r.messages], [isLocal(cfg.OPENAI_BASE_URL) ? "max_tokens" : "max_completion_tokens"]: r.maxTokens ?? 1500 });
    return { text: j.choices?.[0]?.message?.content ?? "", inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 };
  } };
  return { name: p, model, local: isLocal(cfg.OLLAMA_URL), async chat(r) {
    const j = await call(`${cfg.OLLAMA_URL}/api/chat`, {}, { model, stream: false, messages: [{ role: "system", content: r.system }, ...r.messages], options: { num_predict: r.maxTokens ?? 1500, temperature: .3, num_ctx: 8192 } });
    return { text: j.message?.content ?? "", inputTokens: j.prompt_eval_count ?? 0, outputTokens: j.eval_count ?? 0 };
  } };
}

export async function monthSpend() {
  const d = new Date(); const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  return (await db.aiUsage.aggregate({ where: { createdAt: { gte: from } }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
}

let held = 0; // per process; one API process serves the beta

/** Returns null when no provider is configured, the budget is used up, or the call fails; callers then use the offline path.
 *  `reason` says which, so the UI can be honest about it. */
export async function llm(feature: string, userId: string, r: LlmRequest): Promise<{ text: string; engine: string } | { text: null; reason: string }> {
  let p: Provider | null; try { p = provider(); } catch (e: any) { return { text: null, reason: e.message }; }
  if (!p) return { text: null, reason: "No AI provider is configured" };
  const priced = cfg.LLM_INPUT_USD_PER_MTOK > 0 || cfg.LLM_OUTPUT_USD_PER_MTOK > 0;
  if (!p.local && !priced) return { text: null, reason: "Set LLM_INPUT_USD_PER_MTOK and LLM_OUTPUT_USD_PER_MTOK so the spending limit can be enforced" };
  // Money that calls still running may cost is held back, so many questions at once cannot pass the limit together.
  const chars = r.system.length + r.messages.reduce((n, m) => n + m.content.length, 0), hold = p.local ? 0 : ((chars / 3) * cfg.LLM_INPUT_USD_PER_MTOK + (r.maxTokens ?? 1500) * cfg.LLM_OUTPUT_USD_PER_MTOK) / 1e6;
  if (!p.local) { const spent = await monthSpend(); if (spent + held + hold > cfg.LLM_MONTHLY_BUDGET_USD) return { text: null, reason: "The monthly AI budget is used up" }; held += hold; }
  const t0 = Date.now(), log = (x: Partial<LlmReply>, ok: boolean) => db.aiUsage.create({ data: { userId, feature, provider: p.name, model: p.model, inputTokens: x.inputTokens ?? 0, outputTokens: x.outputTokens ?? 0, ok, latencyMs: Date.now() - t0,
    costUsd: p.local ? 0 : ((x.inputTokens ?? 0) * cfg.LLM_INPUT_USD_PER_MTOK + (x.outputTokens ?? 0) * cfg.LLM_OUTPUT_USD_PER_MTOK) / 1e6 } });
  try {
    const out = await p.chat(r); await log(out, !!out.text.trim());
    return out.text.trim() ? { text: out.text.trim(), engine: `${p.name}/${p.model}` } : { text: null, reason: "The AI provider returned an empty answer" };
  } catch (e: any) { console.error(`[llm] ${e.message}`); await log({}, false); return { text: null, reason: "The AI provider could not be reached" }; }
  finally { held -= hold; }
}
export const llmIsLocal = () => { try { return provider()?.local ?? true; } catch { return true; } };
/** AI answers this student may still request today (the day starts at midnight in India). */
export async function aiLeft(userId: string, role: string) {
  if (role === "ADMIN") return cfg.AI_DAILY_LIMIT;
  const IST = 5.5 * 3600_000, from = new Date(Math.floor((Date.now() + IST) / 864e5) * 864e5 - IST);
  return Math.max(0, cfg.AI_DAILY_LIMIT - await db.aiUsage.count({ where: { userId, feature: "tutor", ok: true, createdAt: { gte: from } } }));
}
export const aiAvailable = () => cfg.LLM_PROVIDER !== "none" && !!cfg.LLM_MODEL;
