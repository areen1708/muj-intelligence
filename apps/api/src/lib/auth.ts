import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import type { Prisma, Role, User } from "@muj/database";
import { cfg } from "../config.ts";
import { db } from "./db.ts";

export type AuthUser = Pick<User, "id" | "email" | "name" | "role" | "universityId" | "allowExternalAi" | "language">;
const COOKIE = "muj_session";
const RANK: Record<Role, number> = { STUDENT: 0, CONTRIBUTOR: 1, REVIEWER: 2, ADMIN: 3 };
export const atLeast = (u: { role: Role } | null | undefined, r: Role) => !!u && RANK[u.role] >= RANK[r];

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
export const hashPassword = (p: string) => bcrypt.hash(p, 12);
const DUMMY = bcrypt.hashSync("timing-equaliser", 12);
/** Always runs bcrypt, so response time does not reveal whether the e-mail exists. */
export const checkPassword = async (p: string, h?: string | null) => (await bcrypt.compare(p, h ?? DUMMY)) && !!h;

const cookieOpts = { httpOnly: true, sameSite: "lax", secure: cfg.COOKIE_SECURE, path: "/" } as const;
export async function startSession(res: Response, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + cfg.SESSION_DAYS * 864e5);
  await db.session.create({ data: { id: hash(token), userId, expiresAt } });
  res.cookie(COOKIE, token, { ...cookieOpts, expires: expiresAt });
}
export async function endSession(req: Request, res: Response) {
  const t = req.cookies?.[COOKIE];
  if (t) await db.session.deleteMany({ where: { id: hash(t) } });
  res.clearCookie(COOKIE, cookieOpts);
}
export async function currentUser(req: Request): Promise<AuthUser | null> {
  const t = req.cookies?.[COOKIE];
  if (typeof t !== "string" || !t) return null;
  const s = await db.session.findUnique({ where: { id: hash(t) }, include: { user: { select: { id: true, email: true, name: true, role: true, universityId: true, allowExternalAi: true, language: true } } } });
  return s && s.expiresAt > new Date() ? s.user : null;
}

/** THE access rule for documents. Every query that can return document content must include it.
 *  Private files are visible to their owner only, not even to administrators. */
export function canSee(u: AuthUser): Prisma.ResourceWhereInput {
  const or: Prisma.ResourceWhereInput[] = [{ visibility: "PUBLIC" }, { ownerId: u.id }];
  if (atLeast(u, "REVIEWER")) or.push({ visibility: "PENDING" });
  return { OR: or };
}
