import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { existsSync } from "node:fs";
import path from "node:path";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { createHash } from "node:crypto";
import multer from "multer";
import { ZodError } from "zod";
import { cfg, ROOT } from "./config.ts";
import { ai } from "./lib/ai.ts";
import { db } from "./lib/db.ts";
import { HttpError } from "./lib/errors.ts";
import { openapi, router } from "./lib/router.ts";
import "./routes/auth.ts";
import "./routes/academics.ts";
import "./routes/documents.ts";
import "./routes/questions.ts";
import "./routes/study.ts";
import "./routes/ai.ts";
import "./routes/search.ts";
import "./routes/admin.ts";

/** A campus shares one address, so signed-in people are counted by their session and only strangers by address. */
export const requestKey = (req: { cookies?: Record<string, string>; ip?: string }) => (req.cookies?.muj_session ? "s:" + createHash("sha256").update(req.cookies.muj_session).digest("hex").slice(0, 24) : ipKeyGenerator(req.ip ?? ""));
const tooMany = { windowMs: 60_000, standardHeaders: true, legacyHeaders: false, message: { error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a minute." } } } as const;

export function createApp() {
  const app = express(), origins = cfg.WEB_ORIGIN.split(",");
  app.disable("x-powered-by"); app.set("trust proxy", cfg.TRUST_PROXY);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'wasm-unsafe-eval'"], workerSrc: ["'self'", "blob:"], imgSrc: ["'self'", "data:", "blob:"], styleSrc: ["'self'", "'unsafe-inline'"], fontSrc: ["'self'", "data:"], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: cfg.COOKIE_SECURE ? [] : null } }, strictTransportSecurity: cfg.COOKIE_SECURE }));
  app.use((_q, res, next) => { res.set("X-Robots-Tag", "noindex, nofollow"); next(); });
  app.use(cors({ origin: origins, credentials: true })); app.use(cookieParser());
  // The wide per-address ceiling stops somebody who invents a new cookie for every request.
  app.use("/api", rateLimit({ ...tooMany, limit: cfg.NODE_ENV === "test" ? 100_000 : 20_000 }), rateLimit({ ...tooMany, limit: cfg.NODE_ENV === "test" ? 100_000 : 600, keyGenerator: requestKey }));
  // Second CSRF defence next to SameSite cookies: a browser always sends Origin with a cross-site write.
  app.use("/api", (req, _res, next) => { const o = req.get("origin"); if (o && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !origins.includes(o) && URL.parse(o)?.host !== req.get("host")) return next(new HttpError(403, "BAD_ORIGIN", "This request came from another website")); next(); });
  app.use(express.json({ limit: "2mb" }));
  app.get("/api/health", async (_q, res) => { const [d, s] = await Promise.all([db.$queryRaw`SELECT 1`.then(() => true, () => false), ai.health().then(() => true, () => false)]); res.status(d ? 200 : 503).json({ ok: d && s, database: d, documentService: s }); });
  app.get("/api/openapi.json", (_q, res) => { res.json(openapi()); });
  app.use("/api/v1", router);
  app.use("/api", (_q, _s, next) => next(new HttpError(404, "NOT_FOUND", "There is no such endpoint")));
  const web = path.join(ROOT, "apps/web/dist");
  if (existsSync(web)) { app.use(express.static(web, { index: false, maxAge: "1h" })); app.get(/.*/, (_q, res) => { res.sendFile(path.join(web, "index.html")); }); }
  app.use((e: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return res.end();
    const send = (status: number, code: string, message: string, details?: unknown) => res.status(status).json({ error: { code, message, details } });
    if (e instanceof HttpError) return send(e.status, e.code, e.message, e.status < 500 ? e.details : undefined);
    if (e instanceof ZodError) return send(400, "VALIDATION", e.issues[0] ? `${e.issues[0].path.join(".")}${e.issues[0].path.length ? ": " : ""}${e.issues[0].message}` : "Invalid input", e.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    if (e instanceof multer.MulterError) return send(413, "UPLOAD_LIMIT", e.code === "LIMIT_FILE_SIZE" ? `Files can be at most ${cfg.MAX_UPLOAD_MB} MB` : e.message);
    if (e?.type === "entity.parse.failed") return send(400, "BAD_JSON", "The request body is not valid JSON"); if (e?.type === "entity.too.large") return send(413, "TOO_LARGE", "The request is too large");
    if (e?.code === "P2003") return send(400, "BAD_REFERENCE", "The request refers to something that does not exist");
    console.error(e); return send(500, "INTERNAL", "Something went wrong on the server"); // never leak internals
  });
  return app;
}
