import { config as load } from "dotenv";
import path from "node:path";
import { z } from "zod";

export const ROOT = path.resolve(import.meta.dirname, "../../..");
load({ path: path.join(ROOT, ".env"), quiet: true });

const bool = z.string().default("false").transform((v) => v === "true");
const opt = z.string().optional().transform((v) => v || undefined);
const env = z.object({
  DATABASE_URL: z.string(),
  API_PORT: z.coerce.number().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  AI_SERVICE_URL: z.string().default("http://localhost:8000"),
  AI_SERVICE_TOKEN: z.string().default(""),
  COOKIE_SECURE: bool,
  SESSION_DAYS: z.coerce.number().default(14),
  SIGNUP_CODE: opt,
  ADMIN_EMAIL: opt, ADMIN_PASSWORD: opt,
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_DIR: z.string().default("./storage"),
  S3_ENDPOINT: opt, S3_REGION: z.string().default("us-east-1"), S3_BUCKET: z.string().default("muj"), S3_ACCESS_KEY_ID: opt, S3_SECRET_ACCESS_KEY: opt,
  MAX_UPLOAD_MB: z.coerce.number().default(80),
  STUDENT_STORAGE_MB: z.coerce.number().default(500),
  CLAMSCAN_PATH: opt,
  GOOGLE_DRIVE_API_KEY: opt,
  TRUST_PROXY: z.coerce.number().default(0),
  LLM_PROVIDER: z.enum(["none", "gemini", "openai", "ollama"]).default("none"),
  LLM_MODEL: z.string().default(""),
  GEMINI_API_KEY: opt, OPENAI_API_KEY: opt,
  OPENAI_BASE_URL: z.string().default("https://api.openai.com/v1"),
  OLLAMA_URL: z.string().default("http://localhost:11434"),
  LLM_MONTHLY_BUDGET_USD: z.coerce.number().default(5),
  AI_DAILY_LIMIT: z.coerce.number().default(10), // AI answers one student may request per day; administrators are not limited
  LLM_INPUT_USD_PER_MTOK: z.coerce.number().default(0),
  LLM_OUTPUT_USD_PER_MTOK: z.coerce.number().default(0),
  WORKER_CONCURRENCY: z.coerce.number().default(1),
  NODE_ENV: z.string().default("development"),
});
export const cfg = env.parse(process.env);
export const storageDir = path.resolve(ROOT, cfg.STORAGE_DIR);
/** What makes an installation unsafe once other people can reach it over the internet. */
export function unsafe(c: Pick<typeof cfg, "WEB_ORIGIN" | "COOKIE_SECURE" | "SIGNUP_CODE" | "ADMIN_PASSWORD" | "DATABASE_URL">) {
  if (c.WEB_ORIGIN.split(",").every((o) => ["localhost", "127.0.0.1"].includes(URL.parse(o)?.hostname ?? ""))) return [];
  return [/(^|,)\s*http:/.test(c.WEB_ORIGIN) && "an https:// address", !c.COOKIE_SECURE && "COOKIE_SECURE=true", (c.SIGNUP_CODE ?? "").length < 10 && "SIGNUP_CODE with at least 10 characters", (!c.ADMIN_PASSWORD || c.ADMIN_PASSWORD.length < 12 || c.ADMIN_PASSWORD === "change-this-password") && "your own ADMIN_PASSWORD with at least 12 characters", /:muj@/.test(c.DATABASE_URL) && "your own database password"].filter((x) => x !== false);
}
if (cfg.NODE_ENV === "production" && unsafe(cfg).length) throw new Error(`Not starting on a public address. Set ${unsafe(cfg).join(", ")}.`);
if (cfg.NODE_ENV === "production" && (!cfg.AI_SERVICE_TOKEN || cfg.AI_SERVICE_TOKEN === "change-me")) throw new Error("Set AI_SERVICE_TOKEN in production");
