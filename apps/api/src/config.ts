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
  ADMIN_EMAIL: opt, ADMIN_PASSWORD: opt,
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_DIR: z.string().default("./storage"),
  IMPORT_DIR: z.string().default("./import"),
  S3_ENDPOINT: opt, S3_REGION: z.string().default("us-east-1"), S3_BUCKET: z.string().default("muj"), S3_ACCESS_KEY_ID: opt, S3_SECRET_ACCESS_KEY: opt,
  MAX_UPLOAD_MB: z.coerce.number().default(80),
  CLAMSCAN_PATH: opt,
  GOOGLE_DRIVE_API_KEY: opt,
  TRUST_PROXY: z.coerce.number().default(0),
  LLM_PROVIDER: z.enum(["none", "gemini", "openai", "ollama"]).default("none"),
  LLM_MODEL: z.string().default(""),
  GEMINI_API_KEY: opt, OPENAI_API_KEY: opt,
  OPENAI_BASE_URL: z.string().default("https://api.openai.com/v1"),
  OLLAMA_URL: z.string().default("http://localhost:11434"),
  LLM_MONTHLY_BUDGET_USD: z.coerce.number().default(5),
  LLM_INPUT_USD_PER_MTOK: z.coerce.number().default(0),
  LLM_OUTPUT_USD_PER_MTOK: z.coerce.number().default(0),
  WORKER_CONCURRENCY: z.coerce.number().default(1),
  NODE_ENV: z.string().default("development"),
});
export const cfg = env.parse(process.env);
export const storageDir = path.resolve(ROOT, cfg.STORAGE_DIR);
export const importDir = path.resolve(ROOT, cfg.IMPORT_DIR);
if (cfg.NODE_ENV === "production" && (!cfg.AI_SERVICE_TOKEN || cfg.AI_SERVICE_TOKEN === "change-me")) throw new Error("Set AI_SERVICE_TOKEN in production");
