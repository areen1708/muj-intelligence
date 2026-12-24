/** Help for somebody who forgot the password, or to lock an account: sets a new random password and signs out every device.
 *  npm run account -- reset <email> */
import { randomBytes } from "node:crypto";
import { hashPassword } from "../lib/auth.ts";
import { audit, db } from "../lib/db.ts";

const [cmd, mail] = process.argv.slice(2), email = mail?.toLowerCase();
if (cmd !== "reset" || !email) { console.error("Usage: npm run account -- reset <email>"); process.exit(2); }
const u = await db.user.findUnique({ where: { email } });
if (!u) { console.error(`There is no account ${email}`); process.exit(1); }
const password = randomBytes(12).toString("base64url");
await db.$transaction([db.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(password), totpEnabled: false, totpSecret: null } }), db.session.deleteMany({ where: { userId: u.id } })]);
await audit(null, "user.password-reset", u.id);
console.log(`New password for ${email}: ${password}\nEvery device was signed out. Change it under Settings after signing in.`);
await db.$disconnect();
