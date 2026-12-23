/** Loads the synthetic Operating Systems fixtures, clearly labelled as demo material. `npm run demo -- --remove` deletes them again. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../config.ts";
import { db } from "../lib/db.ts";
import { drain } from "../services/jobs.ts";
import { guessMeta } from "../services/importer.ts";
import { removeDemo } from "../services/demo.ts";
import { ingest } from "../services/uploads.ts";
import { seedCatalogue } from "./catalogue.ts";

await seedCatalogue();
if (process.argv.includes("--remove")) { const r = await removeDemo(null); await drain(); console.log(`Removed ${r.documents} demo documents and ${r.derived} notes, cards, tests, plans and chats made from them.`); }
else {
  const admin = await db.user.findFirst({ where: { role: "ADMIN" } }); if (!admin) throw new Error("Run `npm run db:seed` first (it creates the administrator)");
  const os = await db.subject.findFirstOrThrow({ where: { code: "CSC2201" } }), dir = path.join(ROOT, "tests/fixtures/generated");
  for (const f of ["CSC2201_Course_Handout.pdf", "CSC2201_ETE_2023-24.pdf", "CSC2201_ETE_2024-25.pdf", "CSC2201_MTE_2024-25.pdf", "CSC2201_MAKEUP_2022-23_scanned.pdf", "CSC2201_Lecture_05_Processes_and_Deadlock.pdf", "CSC2201_Lecture_07_Memory_Management.pptx", "CSC2201_Lecture_09_File_and_Disk.pptx", "CSC2201_Assignment_2.docx", "CSC2201_Tutorial_3.pdf"]) {
    const { courseCode, ...m } = guessMeta(f), r = await ingest(admin, f, await readFile(path.join(dir, f)), { subjectId: os.id, category: m.category!, examType: m.examType, academicYear: m.academicYear, visibility: "PUBLIC", isDemo: true, source: { connector: "demo", attribution: "Synthetic test fixture written for this project. Not MUJ material." } });
    console.log(`${r.outcome.padEnd(10)} ${f}`);
  }
  console.log("Processing (OCR and slide conversion take a moment)..."); await drain();
  const bad = await db.processingJob.count({ where: { status: "FAILED" } }); console.log(bad ? `${bad} job(s) failed, see Admin → Jobs` : "Demo data ready.");
}
await db.$disconnect();
