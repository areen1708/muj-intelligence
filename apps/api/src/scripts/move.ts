/** npm run move   Copies everything from the old installation's bucket (OLD_S3_* variables). It REPLACES this database. */
import { db } from "../lib/db.ts";
import { S3Storage } from "../lib/storage.ts";
import { move } from "../services/move.ts";

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Set ${k}`); process.exit(2); } return v; };
const r = await move(new S3Storage({ bucket: need("OLD_S3_BUCKET"), endpoint: need("OLD_S3_ENDPOINT"), region: process.env.OLD_S3_REGION || "auto", accessKeyId: need("OLD_S3_ACCESS_KEY_ID"), secretAccessKey: need("OLD_S3_SECRET_ACCESS_KEY") }));
console.log(`Restored ${r.backup}, copied ${r.files} files.${r.missing.length ? ` MISSING ${r.missing.length}: ${r.missing.slice(0, 5).join(", ")}` : ""}`);
await db.$disconnect();
process.exit(r.missing.length ? 1 : 0);
