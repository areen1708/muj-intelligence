import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { cfg } from "../config.ts";
import { checkPassword, endSession, hashPassword, startSession } from "../lib/auth.ts";
import { audit, db } from "../lib/db.ts";
import { HttpError } from "../lib/errors.ts";
import { route } from "../lib/router.ts";
import { removeResource } from "../services/uploads.ts";
import { newSecret, validCode } from "../lib/totp.ts";

const attempts = { windowMs: 15 * 60_000, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: { code: "RATE_LIMITED", message: "Too many attempts. Please wait a few minutes." } } } as const;
/** 20 failures per account and address, so one person's typos do not lock out everybody on the same Wi-Fi; 200 per address against guessing across accounts. */
const limit = [rateLimit({ ...attempts, limit: cfg.NODE_ENV === "test" ? 10_000 : 200 }), rateLimit({ ...attempts, limit: cfg.NODE_ENV === "test" ? 10_000 : 20, keyGenerator: (r: any) => `${ipKeyGenerator(r.ip ?? "")}|${String(r.body?.email ?? r.user?.id ?? "").trim().toLowerCase().slice(0, 200)}` })];
const email = z.email().max(200).transform((s) => s.toLowerCase());
/** Signing in also accepts a numeric ID, which an operator may set as the administrator's name. Students register with an email. */
const login = z.union([email, z.string().trim().regex(/^\d{6,15}$/)]);
const password = z.string().min(10, "Use at least 10 characters").max(72); // bcrypt ignores everything after 72 bytes
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const me = async (id: string) => db.user.findUniqueOrThrow({ where: { id }, select: { id: true, email: true, name: true, role: true, allowExternalAi: true, language: true, createdAt: true, totpEnabled: true, enrolments: { select: { subjectId: true } } } });

route("get", "/auth/signup", { tag: "Account", summary: "Whether an invite code is needed", public: true }, async () => ({ inviteRequired: !!cfg.SIGNUP_CODE }));
route("post", "/auth/register", { tag: "Account", summary: "Create a student account", public: true, pre: limit, body: z.object({ email, name: z.string().trim().min(1).max(80), password, invite: z.string().trim().max(200).optional() }) }, async ({ body, res }) => {
  if (cfg.SIGNUP_CODE && !same(body.invite ?? "", cfg.SIGNUP_CODE)) throw new HttpError(403, "INVITE_REQUIRED", "This is a private beta. Ask the person who runs it for the invite code.");
  if (await db.user.findUnique({ where: { email: body.email } })) throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists");
  const uni = await db.university.findFirst({ include: { subjects: { where: { offerings: { some: {} } }, select: { id: true } } } });
  const u = await db.user.create({ data: { email: body.email, name: body.name, passwordHash: await hashPassword(body.password), universityId: uni?.id, enrolments: { create: uni?.subjects.map((s) => ({ subjectId: s.id })) ?? [] } } });
  await startSession(res, u.id); return me(u.id);
});
route("post", "/auth/login", { tag: "Account", summary: "Sign in", public: true, pre: limit, body: z.object({ email: login, password: z.string().max(200), code: z.string().trim().max(10).optional() }) }, async ({ body, res }) => {
  const u = await db.user.findUnique({ where: { email: body.email } });
  if (!(await checkPassword(body.password, u?.passwordHash))) throw new HttpError(401, "BAD_CREDENTIALS", "Email or password is incorrect");
  // Asked only after the password was right, so the question does not reveal which accounts use it.
  if (u!.totpEnabled && u!.totpSecret && !validCode(u!.totpSecret, body.code ?? "")) throw new HttpError(401, body.code ? "BAD_CODE" : "CODE_REQUIRED", body.code ? "That code is not correct" : "Enter the 6-digit code from your authenticator app");
  await db.session.deleteMany({ where: { userId: u!.id, expiresAt: { lt: new Date() } } });
  await startSession(res, u!.id); return me(u!.id);
});
route("post", "/auth/logout", { tag: "Account", summary: "Sign out", public: true }, async ({ req, res }) => { await endSession(req, res); return { ok: true }; });
route("get", "/auth/me", { tag: "Account", summary: "Current user", public: true }, async ({ user }) => (user ? me(user.id) : null));
route("patch", "/auth/me", { tag: "Account", summary: "Update profile, language and AI privacy", body: z.object({ name: z.string().trim().min(1).max(80), language: z.enum(["hinglish", "english", "hindi"]), allowExternalAi: z.boolean() }).partial() }, async ({ user, body }) => { await db.user.update({ where: { id: user.id }, data: body }); return me(user.id); });
route("post", "/auth/password", { tag: "Account", summary: "Change password and sign out other devices", pre: limit, body: z.object({ current: z.string().max(200), next: password }) }, async ({ user, body, res }) => {
  const u = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await checkPassword(body.current, u.passwordHash))) throw new HttpError(400, "BAD_CREDENTIALS", "Current password is incorrect");
  await db.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(body.next) } });
  await db.session.deleteMany({ where: { userId: u.id } }); await startSession(res, u.id); return { ok: true };
});
route("get", "/auth/export", { tag: "Account", summary: "Download everything stored about you" }, async ({ user, res }) => {
  const w = { where: { userId: user.id } };
  const [profile, documents, progress, notes, cards, plans, mocks, attempts, chats, bookmarks, exams] = await Promise.all([me(user.id), db.resource.findMany({ where: { ownerId: user.id }, include: { source: true } }), db.studentProgress.findMany({ ...w, include: { topic: { select: { name: true } } } }), db.personalNote.findMany(w), db.flashcard.findMany(w), db.studyPlan.findMany({ ...w, include: { tasks: true } }), db.mockExam.findMany({ ...w, include: { questions: true } }), db.studentAttempt.findMany(w), db.aiConversation.findMany({ ...w, include: { messages: true } }), db.bookmark.findMany(w), db.studentExam.findMany(w)]);
  res.attachment("muj-intelligence-my-data.json"); return { profile, documents, progress, notes, cards, plans, mocks, attempts, chats, bookmarks, exams };
});
route("delete", "/auth/me", { tag: "Account", summary: "Delete the account and all private data", body: z.object({ password: z.string().max(200) }) }, async ({ user, body, req, res }) => {
  const u = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await checkPassword(body.password, u.passwordHash))) throw new HttpError(400, "BAD_CREDENTIALS", "Password is incorrect");
  if (u.role === "ADMIN" && (await db.user.count({ where: { role: "ADMIN" } })) === 1) throw new HttpError(409, "LAST_ADMIN", "Make somebody else an administrator first");
  // Approved shared material stays for other students, without a link to this person. Everything else is erased.
  await db.resource.updateMany({ where: { ownerId: u.id, visibility: "PUBLIC" }, data: { ownerId: null } });
  for (const r of await db.resource.findMany({ where: { ownerId: u.id }, select: { id: true } })) await removeResource(r.id);
  await db.aiUsage.updateMany({ where: { userId: u.id }, data: { userId: null } }); await db.removalRequest.updateMany({ where: { userId: u.id }, data: { userId: null } });
  await db.auditLog.updateMany({ where: { userId: u.id }, data: { userId: null } });
  await endSession(req, res); await db.user.delete({ where: { id: u.id } }); await audit(null, "user.delete", "deleted-account"); return { ok: true };
});

// Two-step sign-in, for people who can change what everybody sees.
route("post", "/auth/2fa/setup", { tag: "Account", summary: "Start two-step sign-in", role: "REVIEWER", pre: limit, body: z.object({ password: z.string().max(200) }) }, async ({ user, body }) => {
  const u = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await checkPassword(body.password, u.passwordHash))) throw new HttpError(400, "BAD_CREDENTIALS", "Password is incorrect");
  if (u.totpEnabled) throw new HttpError(409, "ALREADY_ON", "Two-step sign-in is already on");
  const secret = newSecret(); await db.user.update({ where: { id: u.id }, data: { totpSecret: secret } });
  return { secret, uri: `otpauth://totp/MUJ%20Intelligence:${encodeURIComponent(u.email)}?secret=${secret}&issuer=MUJ%20Intelligence` };
});
route("post", "/auth/2fa/:action", { tag: "Account", summary: "Confirm (enable) or switch off (disable) two-step sign-in with a code", role: "REVIEWER", pre: limit, body: z.object({ code: z.string().trim().max(10) }) }, async ({ user, p, body }) => {
  const u = await db.user.findUniqueOrThrow({ where: { id: user.id } }), on = p.action === "enable";
  if (!["enable", "disable"].includes(p.action)) throw new HttpError(404, "NOT_FOUND", "There is no such endpoint");
  if (!u.totpSecret || !validCode(u.totpSecret, body.code)) throw new HttpError(400, "BAD_CODE", "That code is not correct");
  await db.user.update({ where: { id: u.id }, data: on ? { totpEnabled: true } : { totpEnabled: false, totpSecret: null } });
  await audit(u.id, on ? "user.2fa-on" : "user.2fa-off", u.id); return me(u.id);
});
