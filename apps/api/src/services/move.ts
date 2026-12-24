/** Moves an installation: the newest database backup and every file it refers to, from the old storage into this one. */
import { db } from "../lib/db.ts";
import { storage, type Storage } from "../lib/storage.ts";
import { backupKey, restore } from "./backup.ts";

export async function move(from: Storage) {
  // Seven weekday copies; take the most recent one that exists.
  let key = "";
  for (let back = 0; back < 7 && !key; back++) { const k = backupKey(new Date(Date.now() - back * 864e5)); if (await from.get(k).then(() => true, () => false)) key = k; }
  if (!key) throw new Error("The old storage holds no backup. Restart the old app, wait five minutes and try again.");
  await restore(key, from);
  const keys = new Set((await db.resourceVersion.findMany({ select: { storageKey: true, pdfKey: true } })).flatMap((v) => [v.storageKey, ...(v.pdfKey ? [v.pdfKey] : [])]));
  const missing: string[] = [];
  let files = 0;
  for (const k of keys) try { await storage.put(k, await from.get(k)); files++; } catch { missing.push(k); }
  return { backup: key, files, missing };
}
