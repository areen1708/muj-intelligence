/** Small typed layer over Express: validates input with zod, enforces roles, wraps responses as {data}
 *  and records each route so the OpenAPI document is generated from the code that actually runs. */
import { Router, type NextFunction, type Request, type Response } from "express";
import { z, type ZodType } from "zod";
import type { Role } from "@muj/database";
import { atLeast, currentUser, type AuthUser } from "./auth.ts";
import { forbidden, HttpError } from "./errors.ts";

interface Spec<B, Q> { tag: string; summary: string; body?: ZodType<B>; query?: ZodType<Q>; role?: Role; public?: boolean; pre?: any[] }
interface Ctx<B, Q> { req: Request; res: Response; user: AuthUser; p: Record<string, string>; body: B; query: Q }
type Method = "get" | "post" | "put" | "patch" | "delete";

export const router = Router();
export const registry: { method: Method; path: string; spec: Spec<any, any> }[] = [];

export function route<B = undefined, Q = undefined>(method: Method, path: string, spec: Spec<B, Q>, fn: (c: Ctx<B, Q>) => Promise<unknown>) {
  registry.push({ method, path, spec });
  router[method](path, async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const u = await currentUser(req);
      if (!spec.public && !u) throw new HttpError(401, "UNAUTHENTICATED", "Please sign in");
      if (spec.role && !atLeast(u, spec.role)) throw forbidden();
      (req as any).user = u;
      next();
    } catch (e) { next(e); }
  }, ...(spec.pre ?? []), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = spec.body ? spec.body.parse(req.body ?? {}) : undefined;
      const query = spec.query ? spec.query.parse(req.query) : undefined;
      const out = await fn({ req, res, user: (req as any).user, p: req.params as Record<string, string>, body: body as B, query: query as Q });
      if (!res.headersSent) out && typeof out === "object" && "data" in out && "meta" in out ? res.json(out) : res.json({ data: out ?? null });
    } catch (e) { next(e); }
  });
}

export const page = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) };
export const paged = <T>(data: T[], total: number, q: { page: number; pageSize: number }) => ({ data, meta: { total, page: q.page, pageSize: q.pageSize } });
export const skip = (q: { page: number; pageSize: number }) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });

export function openapi() {
  const paths: Record<string, any> = {};
  for (const { method, path, spec } of registry) {
    const p = "/api/v1" + path.replace(/:(\w+)/g, "{$1}");
    const params: any[] = [...path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    if (spec.query) {
      const js: any = z.toJSONSchema(spec.query, { io: "input", unrepresentable: "any" });
      for (const [name, schema] of Object.entries(js.properties ?? {})) params.push({ name, in: "query", required: js.required?.includes(name) ?? false, schema });
    }
    (paths[p] ??= {})[method] = {
      tags: [spec.tag], summary: spec.summary + (spec.role ? ` (${spec.role.toLowerCase()} or higher)` : ""), parameters: params,
      ...(spec.public ? { security: [] } : {}),
      ...(spec.body ? { requestBody: { required: true, content: { "application/json": { schema: z.toJSONSchema(spec.body, { io: "input", unrepresentable: "any" }) } } } } : {}),
      responses: { 200: { description: "Success: { data, meta? }" }, 400: { description: "Validation error: { error: { code, message, details } }" }, ...(spec.public ? {} : { 401: { description: "Not signed in" } }) },
    };
  }
  return { openapi: "3.1.0", info: { title: "MUJ Intelligence API", version: "1.0.0" }, components: { securitySchemes: { session: { type: "apiKey", in: "cookie", name: "muj_session" } } }, security: [{ session: [] }], paths };
}
