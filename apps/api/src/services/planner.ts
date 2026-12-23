/** Time-boxed study planner: greedy value-per-minute selection with prerequisite closure, then dependency-ordered scheduling. Pure. */
export interface PTopic { id: string; name: string; moduleNumber: number; minutes: number; value: number; score: number; prerequisites: string[]; weak: boolean; numericalShare: number; links: { type: string; label: string; to: string }[]; practice: { label: string; to: string }[] }
export interface PInput { minutes: number; level: "beginner" | "some" | "confident"; preference: "balanced" | "theory" | "numerical"; completed: string[]; breaks: boolean }
export interface PTask { kind: "LEARN" | "PRACTISE" | "REVISE" | "BREAK"; title: string; minutes: number; startMin: number; topicId?: string; links: { type: string; label: string; to: string }[] }
const FAMILIAR = { beginner: 1.25, some: 1, confident: .75 };
const r5 = (x: number) => Math.max(5, Math.round(x / 5) * 5);

export function plan(topics: PTopic[], input: PInput): { tasks: PTask[]; chosen: string[]; left: PTopic[]; studyMinutes: number } {
  const done = new Set(input.completed), by = new Map(topics.map((t) => [t.id, t]));
  const reserveRevise = input.minutes >= 90 ? .12 : .08, blocks = input.breaks ? Math.floor(input.minutes / 100) : 0;
  let budget = input.minutes * (1 - reserveRevise) - blocks * 10;
  // Prerequisites that were never asked themselves only need a quick read.
  const cost = (t: PTopic) => r5(t.minutes * FAMILIAR[input.level] * (t.weak ? 1.2 : 1) * (t.value > 0 ? 1 : .5));
  const value = (t: PTopic) => t.value * (t.weak ? 1.3 : 1) * (input.preference === "balanced" ? 1 : input.preference === "numerical" ? .85 + .3 * t.numericalShare : 1.15 - .3 * t.numericalShare);
  const closure = (id: string, seen = new Set<string>()): Set<string> => { const t = by.get(id); if (!t || done.has(id) || seen.has(id)) return seen; seen.add(id); for (const p of t.prerequisites) closure(p, seen); return seen; };
  const chosen = new Set<string>();
  for (;;) {
    let best: { ids: string[]; ratio: number; c: number } | null = null;
    for (const t of topics) {
      if (chosen.has(t.id) || done.has(t.id) || t.value <= 0) continue;
      const ids = [...closure(t.id)].filter((x) => !chosen.has(x)), c = ids.reduce((a, x) => a + cost(by.get(x)!), 0), v = ids.reduce((a, x) => a + value(by.get(x)!), 0);
      if (c <= budget && (!best || v / c > best.ratio)) best = { ids, ratio: v / c, c };
    }
    if (!best) break;
    best.ids.forEach((x) => chosen.add(x)); budget -= best.c;
  }
  // Highest value first, but never before a prerequisite.
  const order: PTopic[] = [], placed = new Set<string>();
  const place = (t: PTopic) => { if (placed.has(t.id)) return; placed.add(t.id); for (const p of t.prerequisites) if (chosen.has(p)) place(by.get(p)!); order.push(t); };
  [...chosen].map((x) => by.get(x)!).sort((a, b) => value(b) / cost(b) - value(a) / cost(a) || a.moduleNumber - b.moduleNumber).forEach(place);

  const tasks: PTask[] = []; let at = 0, since = 0, breaksLeft = blocks;
  const push = (t: Omit<PTask, "startMin">) => { tasks.push({ ...t, startMin: at }); at += t.minutes; since = t.kind === "BREAK" ? 0 : since + t.minutes; };
  for (const t of order) {
    const c = cost(t), practise = t.practice.length && c >= 15 ? r5(Math.min(c * .4, t.practice.length * 8)) : 0;
    if (breaksLeft > 0 && since >= 80) { push({ kind: "BREAK", title: "Break", minutes: 10, links: [] }); breaksLeft--; }
    push({ kind: "LEARN", title: t.value > 0 ? t.name : `${t.name} (quick read, needed for the next topics)`, minutes: c - practise, topicId: t.id, links: t.links });
    if (practise) push({ kind: "PRACTISE", title: `${t.name}: solve ${Math.min(4, t.practice.length)} question${t.practice.length > 1 ? "s" : ""}`, minutes: practise, topicId: t.id, links: t.practice.slice(0, 4).map((p) => ({ type: "question", ...p })) });
  }
  const rest = Math.floor((input.minutes - at) / 5) * 5;
  if (order.length && rest >= 5) push({ kind: "REVISE", title: "Revise what you covered: formulas, definitions and marked slides", minutes: Math.min(rest, Math.max(15, r5(input.minutes * .2))), links: [] });
  return { tasks, chosen: [...chosen], left: topics.filter((t) => t.value > 0 && !chosen.has(t.id) && !done.has(t.id)).sort((a, b) => b.score - a.score), studyMinutes: at };
}
