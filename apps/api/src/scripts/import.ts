/** Imports a folder from the command line: `npm run import -- ~/Downloads/Sem4 [--dry-run] [--remove-demo]`. Without a path it uses IMPORT_DIR.
 *  --dry-run only shows how each file would be filed. */
import { existsSync } from "node:fs";
import path from "node:path";
import { importDir } from "../config.ts";
import { ai } from "../lib/ai.ts";
import { db } from "../lib/db.ts";
import { removeDemo } from "../services/demo.ts";
import { classifySubjects, decide, folderConnector, runImport } from "../services/importer.ts";
import { drain } from "../services/jobs.ts";
import { assertNoDemo, sniff } from "../services/uploads.ts";

const args = process.argv.slice(2), given = args.find((a) => !a.startsWith("--")), root = given ? path.resolve(process.env.INIT_CWD ?? process.cwd(), given.replace(/^~(?=\/|$)/, process.env.HOME ?? "~")) : importDir;
try {
  if (!existsSync(root)) throw new Error(`The folder ${root} does not exist`);
  const uni = await db.university.findFirst(), admin = await db.user.findFirst({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } }); if (!uni || !admin) throw new Error("Run `npm run setup` first");
  await ai.health();
  if (args.includes("--dry-run")) {
    const subjects = await classifySubjects(uni.id), items = await folderConnector(root).list();
    for (const it of items) { try { const data = await it.fetch(), d = decide(it, await ai.classify(data, sniff(data, it.name), it.path ?? it.name, subjects), subjects); console.log(d.problem ? `?  ${it.path}\n     ${d.problem}` : `ok ${it.path}\n     ${subjects.find((s) => s.id === d.subjectId)!.name} | ${d.meta.category} | ${d.meta.examType ?? "-"} | ${d.meta.academicYear ?? "-"}${d.note ? `\n     ${d.note}` : ""}`); } catch (e: any) { console.log(`?  ${it.path}\n     ${e.message}`); } }
    console.log(`\n${items.length} files checked. Nothing was imported.`);
  } else {
    if (args.includes("--remove-demo")) { const r = await removeDemo(null); console.log(`Removed ${r.documents} demo documents.`); await drain(); }
    await assertNoDemo();
    console.log(`Importing ${root}\nOnly import files you are allowed to use and share.\n`);
    const r = await runImport(admin, folderConnector(root), { visibility: "PUBLIC", universityId: uni.id }), count: Record<string, number> = {};
    for (const l of r.logs) { count[l.outcome] = (count[l.outcome] ?? 0) + 1; if (l.outcome !== "UNCHANGED") console.log(`${l.outcome.padEnd(10)} ${l.item}${l.detail ? `\n           ${l.detail}` : ""}`); }
    console.log(`\n${Object.entries(count).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(", ") || "The folder holds no documents"}. Reading and analysing...`);
    await drain();
    for (;;) { const n = await db.processingJob.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } }); if (!n) break; await new Promise((x) => setTimeout(x, 2000)); await drain(); } // a running server shares the work
    for (const s of await db.subject.findMany({ where: { resources: { some: { visibility: "PUBLIC" } } }, orderBy: { order: "asc" }, include: { _count: { select: { resources: true, questions: true } } } })) console.log(`${s.code}  ${s.name}: ${s._count.resources} documents, ${s._count.questions} questions`);
    const bad = await db.processingJob.count({ where: { status: "FAILED" } }); if (bad) console.log(`${bad} document(s) could not be processed. See Admin, Documents.`);
  }
} catch (e: any) { console.error(e.message); process.exitCode = 1; }
await db.$disconnect();
