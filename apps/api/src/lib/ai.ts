/** Typed client for the Python document service. */
import { cfg } from "../config.ts";
import { HttpError } from "./errors.ts";

export type Word = [string, number, number, number, number];
export interface PBlock { order: number; kind: string; level: number; text: string; words: Word[]; bbox: number[]; confidence: number }
export interface PPage {
  number: number; width: number; height: number; rotation: number; title: string | null; text: string; notes: string | null; wordCount: number;
  hasFormula: boolean; hasNumerical: boolean; hasDiagram: boolean; hasTable: boolean; hasCode: boolean; ocr: boolean; confidence: number; blocks: PBlock[];
}
export interface PQuestion {
  order: number; section: string | null; number: string; sub: string | null; label: string; context: string | null; text: string; marks: number | null; type: string;
  isNumerical: boolean; bloom: string | null; bloomPrinted: boolean; courseOutcome: string | null; choiceGroup: string | null; choiceOption: string | null; page: number;
  regions: { page: number; rect: number[] }[]; confidence: number;
}
export interface PTopic { name: string; key: string; aliases: { alias: string; origin: string }[]; lectures: number[]; children: PTopic[] }
export interface BankTopic { id: string; name: string; aliases: string[]; module?: string; parentId: string | null; prerequisites: string[] }
export interface ClassifySubject { id: string; code: string; name: string; kind: string; previousCodes: string[]; topics: { id: string; name: string; aliases: string[] }[] }
export interface Classified { subjectId: string | null; subjectEvidence: string; conflict: string | null; foreignCode: string | null; category: string | null; categoryEvidence: string; examType: string | null; academicYear: string | null; ocr: boolean }
export interface BankQuestion { id: string; text: string; context?: string | null; topicIds?: string[]; primaryTopicId?: string | null }

async function send(path: string, init: RequestInit, ms = 300_000) {
  let r: Response;
  try {
    r = await fetch(cfg.AI_SERVICE_URL + path, { ...init, headers: { ...init.headers, "x-service-token": cfg.AI_SERVICE_TOKEN }, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new HttpError(503, "AI_SERVICE_DOWN", `Document service is not reachable at ${cfg.AI_SERVICE_URL}. Is it running?`, String(e));
  }
  if (!r.ok) {
    const t = await r.text();
    let detail = t.slice(0, 500);
    try { const d = JSON.parse(t).detail; if (typeof d === "string") detail = d; } catch { /* not JSON */ }
    throw new HttpError(r.status === 422 ? 422 : 502, r.status === 422 ? "DOCUMENT_ERROR" : "AI_SERVICE_ERROR", detail);
  }
  return r;
}
const post = async <T>(path: string, body: unknown): Promise<T> =>
  (await send(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<T>;

export const ai = {
  health: async () => (await send("/health", {}, 5000)).json(),
  async extract(file: Buffer, ext: string) {
    const f = new FormData();
    f.set("ext", ext); f.set("file", new Blob([new Uint8Array(file)]), `file.${ext}`);
    return (await send("/extract", { method: "POST", body: f })).json() as Promise<{ pageCount: number; pages: PPage[]; ocrUsed: boolean; confidence: number; pdfBase64: string | null }>;
  },
  async classify(file: Buffer, ext: string, path: string, subjects: ClassifySubject[]) {
    const f = new FormData(); f.set("ext", ext); f.set("path", path); f.set("subjects", JSON.stringify(subjects)); f.set("file", new Blob([new Uint8Array(file)]), `file.${ext}`);
    return (await send("/classify", { method: "POST", body: f })).json() as Promise<Classified>;
  },
  parseQuestions: (pages: PPage[], source: string) =>
    post<{ meta: Record<string, any>; questions: PQuestion[]; choiceRules: Record<string, { pick: number; evidence: string }>; sections: any[]; warnings: string[] }>("/parse-questions", { pages, source }),
  parseSyllabus: (pages: PPage[]) =>
    post<{ modules: { number: number; title: string; topics: PTopic[] }[]; outcomes: any[]; dependencies: { topic: string; prerequisite: string }[]; warnings: string[] }>("/parse-syllabus", { pages }),
  embed: async (texts: string[]) => (texts.length ? (await post<{ vectors: number[][] }>("/embed", { texts })).vectors : []),
  normalise: async (texts: string[]) => (await post<{ keys: string[] }>("/normalise", { texts })).keys,
  assignTopics: async (questions: BankQuestion[], topics: BankTopic[]) =>
    (await post<{ assignments: { id: string; topics: { topicId: string; confidence: number; method: string; isPrimary: boolean; weight: number }[] }[] }>("/assign-topics", { questions, topics })).assignments,
  similarities: (questions: BankQuestion[], topics: BankTopic[]) =>
    post<{ pairs: { aId: string; bId: string; category: string; score: number; components: object }[]; clusters: { questionIds: string[]; canonicalId: string; label: string; pattern: string; confidence: number }[] }>("/similarities", { questions, topics }),
  mapDocument: (pages: object[], topics: BankTopic[], questions: BankQuestion[]) =>
    post<{
      annotations: { pageId: string; blockId: string; topicId: string; kind: string; target: string; text: string; rects: number[][]; score: number }[];
      pageTopics: { pageId: string; topicId: string; kind: string; score: number }[]; questionPages: { questionId: string; pageId: string; kind: string; score: number }[];
    }>("/map-document", { pages, topics, questions }),
  evaluate: (b: { question: string; answer: string; maxMarks: number; points: { text: string }[]; expected?: string | null; type?: string }) =>
    post<{ score: number | null; maxScore: number; covered: string[]; missing: string[]; feedback: string[]; method: string }>("/evaluate-answer", b),
  export: async (markdown: string, format: "pdf" | "docx") =>
    Buffer.from(await (await send("/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown, format }) })).arrayBuffer()),
};
