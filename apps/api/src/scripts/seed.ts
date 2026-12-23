import { cfg } from "../config.ts";
import { hashPassword } from "../lib/auth.ts";
import { db } from "../lib/db.ts";
import { seedCatalogue } from "./catalogue.ts";

const r = await seedCatalogue();
console.log(`Semester 4 catalogue ready: ${r.subjects} subjects.`);
if (cfg.ADMIN_EMAIL && cfg.ADMIN_PASSWORD) {
  const email = cfg.ADMIN_EMAIL.toLowerCase();
  const subs = await db.subject.findMany({ select: { id: true } }), enrolments = { create: subs.map((x) => ({ subjectId: x.id })) }, old = await db.user.findUnique({ where: { email }, include: { _count: { select: { enrolments: true } } } });
  if (old) { if (!old._count.enrolments) await db.user.update({ where: { id: old.id }, data: { enrolments } }); console.log(`Administrator ${email} already exists.`); }
  else { await db.user.create({ data: { email, enrolments, name: "Administrator", role: "ADMIN", universityId: r.uni.id, passwordHash: await hashPassword(cfg.ADMIN_PASSWORD) } }); console.log(`Created administrator ${email}. Sign in with ADMIN_PASSWORD from .env.`); }
}
await db.$disconnect();
