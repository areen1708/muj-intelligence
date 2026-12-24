/** npm run restore -- backups/db-3.json.gz   Replaces the whole database with that day's copy. Stop the app first. */
import { db } from "../lib/db.ts";
import { restore } from "../services/backup.ts";

const key = process.argv[2];
if (!key?.startsWith("backups/")) { console.error("Usage: npm run restore -- backups/db-<0-6>.json.gz   (0 is Sunday)"); process.exit(2); }
console.log(`Restored ${await restore(key)} blocks of rows from ${key}.`);
await db.$disconnect();
