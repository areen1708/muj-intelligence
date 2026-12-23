/** Exact working for operating systems numericals as exam papers word them: several algorithms in one question and
 *  values in tables. Every solver returns null unless all the values it needs are readable, and shows the values it read. */
import { headMovement, pageFaults } from "./solvers.ts";

interface Part { solver: string; read: string; results: [name: string, answer: string][]; steps: string[] }
const r2 = (x: number) => String(Math.round(x * 100) / 100);
const WORD: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const num = (s: string) => WORD[s.toLowerCase()] ?? Number(s);

/** Lists such as "98, 183, 37 and 14". A list that runs into an unreadable value ("520, 511,$12") is dropped. */
export function lists(t: string) {
  const out: { v: number[]; before: string }[] = [];
  for (const m of t.matchAll(/(?<![\d.])\d+(?:\s*(?:,\s*(?:and\s+)?|\band\s+|&\s*|\.\s+(?=\d+\s*[,.]))\d+){2,}/gi)) {
    const end = m.index + m[0].length, after = t.slice(end, end + 6), from = Math.max(0, m.index - 130);
    if (/^(\s*[,.]?\s*[$\d@#]|\.\d)/.test(after) || /[$@#]\s*$|\d\s*,\s*[A-Za-z]{0,2}\s*,?\s*$/.test(t.slice(from, m.index))) continue;
    out.push({ v: (m[0].match(/\d+/g) ?? []).map(Number), before: t.slice(from, m.index) });
  }
  return out;
}
/** The number that answers each pattern, or null when the text gives two different ones. */
const only = (t: string, rx: RegExp): number | null => { const v = new Set([...t.matchAll(rx)].map((m) => num(m[1]))); return v.size === 1 ? [...v][0] : null; };

// ───────────── page replacement ─────────────
function paging(t: string): Part | null {
  if (!/page faults?|page[- ]replacement|hit ratio/i.test(t) || /address(?:es)?,|sequence of addresses/i.test(t)) return null;
  const algos = ([["FIFO", /\bFIFO\b|first[- ]in[- ]first[- ]out/i], ["LRU", /\bLRU\b|least recently used/i], ["OPTIMAL", /\boptimal\b|\bOPT\b/i]] as const).filter(([, rx]) => rx.test(t)).map(([a]) => a);
  const all = lists(t).filter((l) => l.v.length >= 5), named = all.filter((l) => /string|reference/i.test(l.before)), ref = (named.length ? named : all.length === 1 && !/head|cylinder|track/i.test(t) ? all : [])[0]?.v;
  const f = new Set([...t.matchAll(/\b(\d+|two|three|four|five|six|seven)[\s-]*(?:empty\s+|free\s+|physical\s+)?(?:pages?[\s-]*)?frames?\b/gi), ...t.matchAll(/frames?\s*(?:=|is|are)?\s*(\d+)\b/gi)].map((m) => num(m[1])).filter((n) => n > 0 && n < 11));
  if (!algos.length || !ref || !f.size || f.size > 3 || [...f].some((n) => n >= ref.length)) return null;
  const ratio = /ratio/i.test(t), p: Part = { solver: "Page replacement", read: `reference string ${ref.join(", ")}; ${[...f].join(" and ")} frames, empty at the start`, results: [], steps: [] };
  for (const n of f) for (const a of algos) {
    const x = pageFaults(ref, n, a), name = (a === "OPTIMAL" ? "Optimal" : a) + (f.size > 1 ? ` with ${n} frames` : "");
    p.results.push([name, `${x.faults} page faults${ratio ? ` (fault ratio ${x.faults}/${ref.length} = ${r2((100 * x.faults) / ref.length)}%, hit ratio ${r2(100 - (100 * x.faults) / ref.length)}%)` : ""}`]);
    p.steps.push(`${name}: ${{ FIFO: "replace the page loaded first", LRU: "replace the page unused for the longest time", OPTIMAL: "replace the page needed furthest in the future" }[a]}`, ...x.rows, `${name}: ${x.faults} page faults out of ${ref.length} references`);
  }
  return p;
}

// ───────────── disk scheduling ─────────────
export function sweep(queue: number[], head: number, up: boolean, algo: "SCAN" | "C-SCAN" | "LOOK" | "C-LOOK", max: number) {
  const s = [...new Set(queue)].sort((a, b) => a - b), hi = s.filter((x) => x >= head), lo = s.filter((x) => x < head).reverse(), first = up ? hi : lo, rest = up ? lo : hi, path = [head, ...first];
  const wall = up ? max : 0, other = up ? 0 : max;
  if (rest.length) {
    if (algo.endsWith("SCAN") && path.at(-1) !== wall) path.push(wall);
    if (algo.startsWith("C-")) { if (algo === "C-SCAN") path.push(other); path.push(...[...rest].reverse()); } else path.push(...rest);
  }
  const clean = path.filter((x, i) => !i || x !== path[i - 1] || i === 1 && first[0] === head);
  return { path: clean, total: clean.slice(1).reduce((a, x, i) => a + Math.abs(x - clean[i]), 0), jump: algo === "C-SCAN" && rest.length ? max : algo === "C-LOOK" && rest.length ? Math.abs(first.at(-1)! - rest.at(-1)!) : 0 };
}
function disk(t: string): Part | null {
  if (!/\bdisk\b/i.test(t)) return null;
  const queue = lists(t).filter((l) => l.v.length >= 4 && !/string/i.test(l.before.slice(-60)) && /queue|request|cylinder|track|order/i.test(l.before))[0]?.v; if (!queue) return null;
  const size = t.match(/\b0\s*(?:to|through|-|–)\s*(\d+)/i), count = t.match(/\b(\d+)\s*(?:cylinders|tracks)\b/i), max = size ? Number(size[1]) : count ? Number(count[1]) - 1 : null;
  const cur = t.match(/(?:track|cylinder|position|head)\s*(?:number\s*)?(\d+)\s*(?:,|and)?\s*(?:and\s*)?(?:at the\s*)?(?:previous|from previous)/i);
  const rest = t.replace(/\d+(?:\s*(?:,\s*(?:and\s+)?|and\s+|\.\s+(?=\d))\d+){3,}/gi, "queue"); // the queue itself is never the head
  const h = cur ?? rest.match(/\b(?:head|arm)\b(?:(?!\d|\$|queue)[^.;]){0,60}?(\d+)/i); if (!h) return null;
  const head = Number(h[1]), prev = t.match(/previous (?:request|position)\D{0,40}?(\d+)/i);
  if ((max !== null && [head, ...queue].some((x) => x > max)) || head > 5000) return null;
  const said = (s: string) => (/(higher|larger|increasing|greater|\bright\b|upward)/i.test(s) ? true : /(lower|smaller|decreasing|\bleft\b|downward|inward)/i.test(s) ? false : null);
  const dirs = [...t.matchAll(/(?:mov\w*|direction|heading)\s+(?:in\s+)?(?:an?\s+|the\s+)?(?:towards?\s+)?(?:the\s+)?(higher|larger|increasing|greater|right|upward|lower|smaller|decreasing|left|downward)/gi)].map((m) => said(m[1]));
  for (const m of t.matchAll(/mov\w*\s+towards?\s+(?:the\s+)?(?:cylinder|track)\s*(?:number\s*)?(\d+)/gi)) dirs.push(Number(m[1]) > head);
  const up = new Set(dirs).size === 1 ? dirs[0]! : !dirs.length && prev && Number(prev[1]) !== head ? head > Number(prev[1]) : null;
  const list: string[] = [], add = (n: string, rx: RegExp) => { if (rx.test(t)) list.push(n); };
  add("FCFS", /\bFCFS\b|first[- ]come/i); add("SSTF", /\bSSTF\b|shortest seek/i); add("SCAN", /(?<!C\s?-\s?|circular\s)\bSCAN\b/i); add("C-SCAN", /\bC\s?-\s?SCAN\b|\bCSCAN\b/i); add("LOOK", /(?<!C\s?-\s?)\bLOOK\b/); add("C-LOOK", /\bC\s?-\s?LOOK\b|\bCLOOK\b/i);
  const p: Part = { solver: "Disk scheduling", read: `queue ${queue.join(", ")}; head at ${head}${max !== null ? `; cylinders 0 to ${max}` : ""}${up !== null ? `; moving towards ${up ? "higher" : "lower"} numbers` : ""}`, results: [], steps: [] }, skipped: string[] = [];
  for (const a of list) {
    const simple = a === "FCFS" || a === "SSTF"; if (!simple && (up === null || (a.endsWith("SCAN") && max === null))) { skipped.push(a); continue; }
    const x = simple ? { ...headMovement(queue, head, a as "FCFS"), jump: 0 } : sweep(queue, head, up!, a as "SCAN", max ?? 0);
    p.results.push([a, `${x.total} cylinders${x.jump ? ` (${x.total - x.jump} if the return jump is not counted)` : ""}`]);
    p.steps.push(`${a} order: ${x.path.join(" → ")}`, `Movements: ${x.path.slice(1).map((v, i) => `|${v} - ${x.path[i]}| = ${Math.abs(v - x.path[i])}`).join(", ")}`, `${a}: total head movement = ${x.total} cylinders`);
    if (/change its direction|direction changes?/i.test(t)) { const d = x.path.slice(1).map((v, i) => Math.sign(v - x.path[i])).filter(Boolean); let was = prev ? Math.sign(head - Number(prev[1])) : d[0], n = 0; for (const s of d) { if (s !== was) n++; was = s; } p.results.at(-1)![1] += `, ${n} direction changes`; p.steps.push(`${a}: the head changes direction ${n} time(s)`); }
  }
  if (skipped.length) p.steps.push(`Not computed: ${skipped.join(", ")}, because the question does not clearly give ${up === null ? "one direction of movement" : "the number of cylinders"}`);
  return p.results.length ? p : null;
}

// ───────────── CPU scheduling ─────────────
export interface Proc { name: string; at: number; burst: number; prio?: number }
export type Rule = "FCFS" | "SJF" | "SRTF" | "RR" | "PRIORITY" | "PRIORITY-P";
/** Ties go to the earlier arrival, then the earlier row. In Round Robin a process arriving at the end of a slice joins before the interrupted one. */
export function cpu(ps: Proc[], rule: Rule, q = 0, highWins = false) {
  const left = ps.map((p) => p.burst), done: number[] = [], first: number[] = [], gantt: [string, number, number][] = [], order = ps.map((_, i) => i).sort((a, b) => ps[a].at - ps[b].at || a - b); let t = 0;
  const run = (i: number, d: number) => { first[i] ??= t; const g = gantt.at(-1); if (g && g[0] === ps[i].name && g[2] === t && rule !== "RR") g[2] += d; else gantt.push([ps[i].name, t, t + d]); t += d; left[i] -= d; if (!left[i]) done[i] = t; };
  if (rule === "RR") {
    const wait = [...order], ready: number[] = [], admit = () => { while (wait.length && ps[wait[0]].at <= t) ready.push(wait.shift()!); };
    while (wait.length || ready.length) { admit(); if (!ready.length) { t = ps[wait[0]].at; continue; } const i = ready.shift()!; run(i, Math.min(q, left[i])); admit(); if (left[i]) ready.push(i); }
  } else {
    const rank = (i: number) => (rule === "FCFS" ? 0 : rule === "SJF" ? ps[i].burst : rule === "SRTF" ? left[i] : highWins ? -ps[i].prio! : ps[i].prio!), step = rule === "SRTF" || rule === "PRIORITY-P";
    while (order.some((i) => left[i])) { const r = order.filter((i) => left[i] && ps[i].at <= t); if (!r.length) { t = Math.min(...order.filter((i) => left[i]).map((i) => ps[i].at)); continue; } const i = r.reduce((a, b) => (rank(b) < rank(a) ? b : a)); run(i, step ? 1 : left[i]); }
  }
  const turn = ps.map((p, i) => done[i] - p.at); return { gantt, done, turn, wait: turn.map((x, i) => x - ps[i].burst), response: ps.map((p, i) => first[i] - p.at), switches: gantt.slice(1).filter((g, i) => g[0] !== gantt[i][0]).length };
}
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
function procs(t: string): Proc[] | null {
  const unit = String.raw`(?:\s*\((?:ms|msec|sec|s|milliseconds)\))?`, col = String.raw`(?:(?:arrival|cpu[\s-]*burst|burst|execution|service)(?:\s*time)?${unit}|priority)`;
  const m = t.match(new RegExp(String.raw`process(?:es)?(?:\s*(?:id|name|no\.?))?\s+(${col}(?:\s+${col}){0,2})\s+(?=[A-Z]\w?\s+\d)`, "i"));
  if (m) {
    const cols = (m[1].match(/arrival|burst|execution|service|priority/gi) ?? []).map((c) => (/arr/i.test(c) ? "at" : /pri/i.test(c) ? "prio" : "burst")); if (!cols.includes("burst") || new Set(cols).size !== cols.length) return null;
    const row = new RegExp(String.raw`^\s*([A-Z]\d?)((?:\s+(?:\d+|[IV]+)(?![\w.])){${cols.length}})(?=\s|$)`), out: Proc[] = []; let s = t.slice(m.index! + m[0].length);
    for (let r = s.match(row); r; r = s.match(row)) { const v = r[2].trim().split(/\s+/), o: any = { name: r[1], at: 0 }; cols.forEach((c, i) => (o[c] = ROMAN[v[i]] ?? Number(v[i]))); out.push(o); s = s.slice(r[0].length); }
    const letters = /^[A-Z]$/.test(out[0]?.name ?? ""), base = out[0]?.name, next = (i: number) => (letters ? String.fromCharCode(base.charCodeAt(0) + i) : base[0] + (Number(base.slice(1)) + i));
    if (out.length < 3 || out.some((p, i) => p.name !== next(i) || !p.burst || Number.isNaN(p.burst + p.at)) || /^\s*(?:\d|[A-Z]\d\b)/.test(s)) return null; // a row was lost or misread
    return cols.includes("at") || /same time|at time 0|arrival time (?:is )?0|arrive[sd]? together/i.test(t) || !/arriv/i.test(t) ? out : null;
  }
  const ls = lists(t), b = ls.find((l) => /(burst times?|require|need)[^\d]{0,25}$/i.test(l.before))?.v, a = ls.find((l) => /(arriv\w*|times)[^\d]{0,25}$/i.test(l.before) && !/burst times?[^\d]{0,25}$/i.test(l.before))?.v;
  if (!b || b.length > 8) return null; if (a ? a.length !== b.length : !/same time|at time 0/i.test(t)) return null;
  return b.map((x, i) => ({ name: `P${i + 1}`, burst: x, at: a?.[i] ?? 0 }));
}
function scheduling(t: string): Part | null {
  if (!/schedul|round robin|\bSJF\b|\bFCFS\b|\bSRTF\b/i.test(t) || /two processors|I\/O time|\bIO \d/i.test(t)) return null;
  const ps = procs(t); if (!ps) return null;
  const q = only(t, /(?:quantum|quanta|time[\s-]*slice|\bq)\s*(?:\w+\s+){0,2}?(?:=|of|is|:)?\s*\(?(\d+)/gi), rules: [Rule, string][] = [];
  const non = /non[\s-]*pre-?\s?emptive/i.test(t), bare = t.replace(/non[\s-]*pre-?\s?emptive/gi, "NONP"), pre = /pre-?\s?emptive/i.test(bare);
  if (/\bFCFS\b|first[- ]come/i.test(t)) rules.push(["FCFS", "FCFS"]);
  const srtf = /\bSRTF\b|\bSRT\b|shortest[- ]remaining/i.test(t) || /pre-?\s?emptive\s+(?:SJF|shortest[- ]job)|(?:SJF|shortest[- ]job[- ]first)\s*\(?\s*pre-?\s?emptive/i.test(bare);
  if (/\bSJF\b|shortest[- ]job/i.test(bare.replace(/pre-?\s?emptive\s+(?:SJF|shortest[- ]job)/gi, ""))) rules.push(["SJF", "SJF (non-preemptive)"]);
  if (srtf) rules.push(["SRTF", "SRTF (preemptive SJF)"]);
  if (/round[\s-]*robin|\bRR\b/i.test(t)) { if (!q) return null; rules.push(["RR", `Round Robin, quantum ${q}`]); }
  const high = /(larger|higher|greater|bigger|highest)\s+(?:the\s+)?(?:priority\s+)?(?:number|value|integer)/i.test(t), low = /(smaller|lower|lowest|smallest)\s+(?:the\s+)?(?:priority\s+)?(?:number|value|integer)|number\D{0,4}1\D{0,4}(?:indicates|is|means)\s+(?:the\s+)?highest/i.test(t);
  if (/priority/i.test(t) && /priority(?:[\s-]+(?:\w+\s+){0,2}schedul|[\s-]based)|(?:emptive|using)\s+priority/i.test(t)) {
    if (ps.some((p) => !p.prio) || high === low) return null; if (/equal priority|same priority/i.test(t)) return null;
    if (non || !pre) rules.push(["PRIORITY", "Priority (non-preemptive)"]);
    if (pre && /pre-?\s?emptive\s+priority|priority\s*\(?pre-?\s?emptive/i.test(bare)) rules.push(["PRIORITY-P", "Priority (preemptive)"]);
  }
  if (!rules.length) return null;
  const w = /waiting|\bWT\b/i.test(t), ta = /turn[\s-]*around|\bTAT\b/i.test(t), rs = /response time/i.test(t), cs = /context switch/i.test(t); if (!w && !ta && !rs && !cs) return null;
  const avg = (v: number[]) => `${r2(v.reduce((a, b) => a + b, 0) / v.length)} ms`;
  const p: Part = { solver: "CPU scheduling", read: ps.map((x) => `${x.name} arrives ${x.at}, burst ${x.burst}${x.prio ? `, priority ${x.prio}` : ""}`).join("; "), results: [], steps: [] };
  for (const [rule, name] of rules) {
    const x = cpu(ps, rule, q ?? 0, high);
    p.results.push([name, [w && `average waiting time ${avg(x.wait)}`, ta && `average turnaround time ${avg(x.turn)}`, rs && `average response time ${avg(x.response)}`, cs && `${x.switches} context switches`].filter(Boolean).join(", ")]);
    p.steps.push(`${name} Gantt chart: ${x.gantt.map(([n, a, b]) => `${n} (${a}-${b})`).join(", ")}`, `Turnaround = completion - arrival: ${ps.map((y, i) => `${y.name} ${x.done[i]} - ${y.at} = ${x.turn[i]}`).join(", ")}`, `Waiting = turnaround - burst: ${ps.map((y, i) => `${y.name} ${x.turn[i]} - ${y.burst} = ${x.wait[i]}`).join(", ")}`, `${name}: ${p.results.at(-1)![1]}`);
  }
  return p;
}

// ───────────── Banker's algorithm and deadlock detection ─────────────
export function safe(alloc: number[][], need: number[][], avail: number[]) {
  const work = [...avail], left = alloc.map((_, i) => i), seq: number[] = [], rows: string[] = [];
  for (let moved = true; moved && left.length; ) { moved = false; for (const i of [...left]) if (need[i].every((n, k) => n <= work[k])) { const was = work.join(" "); alloc[i].forEach((a, k) => (work[k] += a)); seq.push(i); left.splice(left.indexOf(i), 1); rows.push(`P${i}: needs (${need[i].join(" ")}) ≤ available (${was}), so it runs and releases (${alloc[i].join(" ")}); available = (${work.join(" ")})`); moved = true; } }
  return { ok: !left.length, seq, left, rows };
}
function bankers(t: string): Part | null {
  if (!/banker|safe state|safe sequence|deadlock/i.test(t)) return null;
  const h = t.match(/process(?:es)?\s+((?:(?:max(?:imum)?|allocat(?:ion|ed)|alloc|request|req|available|avail|need)\.?:?\s+){2,4})/i); if (!h) return null;
  const cols = (h[1].match(/max|alloc|req|avail|need/gi) ?? []).map((c) => c.toLowerCase()); if (cols.at(-1) !== "avail" || !cols.includes("alloc") || new Set(cols).size !== cols.length) return null;
  const body = t.slice(h.index! + h[0].length).replace(/[(),|]/g, " "), rows: number[][] = []; let s = body.slice(Math.max(0, body.search(/\bP\s?\d\b/))), base = -1;
  for (let m = s.match(/^\s*P\s?(\d)((?:\s+\d+(?![\w.)]))+)/); m; m = s.match(/^\s*P\s?(\d)((?:\s+\d+(?![\w.)]))+)/)) { if (base < 0) base = Number(m[1]); if (Number(m[1]) !== base + rows.length) return null; rows.push(m[2].trim().split(/\s+/).map(Number)); s = s.slice(m[0].length); }
  const k = rows.length > 2 ? rows[0].length / cols.length : 0; if (!Number.isInteger(k) || k < 2 || k > 5 || rows.slice(1).some((r) => r.length !== k * (cols.length - 1))) return null;
  const get = (c: string) => { const i = cols.indexOf(c); return i < 0 ? null : rows.map((r) => r.slice(i * k, (i + 1) * k)); }, alloc = get("alloc")!, max = get("max"), avail = rows[0].slice(-k);
  const need = max ? max.map((r, i) => r.map((x, j) => x - alloc[i][j])) : get("need") ?? get("req"); if (!need || need.some((r) => r.some((x) => x < 0))) return null; // a value was misread
  const P = (i: number) => `P${i + base}`, name = (r: string) => (base ? r.replace(/^P(\d)/, (_, d) => P(Number(d))) : r), total = avail.map((a, j) => a + alloc.reduce((x, r) => x + r[j], 0)), detect = !max && cols.includes("req");
  const x = safe(alloc, need, avail), verdict = (y: typeof x) => (y.ok ? `${detect ? "no deadlock" : "safe state"}, sequence ${y.seq.map(P).join(" → ")}` : `${detect ? "deadlock" : "unsafe state"}, ${y.left.map(P).join(", ")} cannot finish`);
  const p: Part = { solver: detect ? "Deadlock detection" : "Banker's algorithm", read: `${alloc.map((r, i) => `${P(i)} allocation (${r.join(" ")})${max ? ` maximum (${max[i].join(" ")})` : ` request (${need[i].join(" ")})`}`).join("; ")}; available (${avail.join(" ")})`, results: [[detect ? "State as given" : "System", verdict(x)]], steps: [] };
  p.steps.push(`Total resources = available + all allocations = (${total.join(" ")})`); if (max) p.steps.push(`Need = Max - Allocation: ${need.map((r, i) => `${P(i)} (${r.join(" ")})`).join(", ")}`);
  p.steps.push(...x.rows.map(name), `Result: ${verdict(x)}${x.ok ? ". Other valid orders may exist." : ""}`);
  const rq = t.match(/request\s+(?:from|of|by)\s+(?:process\s+)?P\s?(\d)\D{0,50}\(\s*(\d+(?:[\s,]+\d+)+)\s*\)/i);
  if (rq && max) {
    const i = Number(rq[1]) - base, r = (rq[2].match(/\d+/g) ?? []).map(Number);
    if (alloc[i] && r.length === k) {
      const over = r.some((n, j) => n > need[i][j]), wait = r.some((n, j) => n > avail[j]), y = over || wait ? null : safe(alloc.map((a, j) => (j === i ? a.map((n, z) => n + r[z]) : a)), need.map((a, j) => (j === i ? a.map((n, z) => n - r[z]) : a)), avail.map((n, z) => n - r[z]));
      const v = over ? "not valid, it exceeds the declared need" : wait ? "cannot be granted now, not enough is available" : y!.ok ? `can be granted, new safe sequence ${y!.seq.map(P).join(" → ")}` : "cannot be granted, it would leave an unsafe state"; p.results.push([`Request (${r.join(" ")}) by ${P(i)}`, v]); p.steps.push(`Request (${r.join(" ")}) by ${P(i)}: need (${need[i].join(" ")}), available (${avail.join(" ")})`, ...(y?.rows.map(name) ?? []), `The request ${v}`);
    }
  }
  return p;
}

// ───────────── memory ─────────────
function tlb(t: string): Part | null {
  if (!/\bTLB\b|look-?\s?aside/i.test(t) || !/effective|EMAT|\bEAT\b/i.test(t) || /page[- ]fault (?:rate|probability|service)|cache/i.test(t)) return null;
  const n = String.raw`\D{0,25}?(\d+)\s*(?:ns|nanosec)`, c = only(t, new RegExp(String.raw`(?:TLB|LB|look-?\s?aside buffer)\s*(?:access|search|lookup)(?:\s*time)?` + n, "gi")), m = only(t, new RegExp(String.raw`memory\s*access(?:\s*time)?` + n, "gi")), h = only(t, /hi[tl]\s*(?:ratio|rate)\D{0,12}(\d+)\s*%/gi);
  if (!m) return null; const lv = t.match(/\b(two|three|four|2|3|4)[\s-]*level/i), L = lv ? num(lv[1]) : /multi-?\s?level/i.test(t) ? 0 : 1; if (!L) return null;
  const p: Part = { solver: "Effective access time", read: `memory access ${m} ns; ${L}-level page table${c ? `; TLB access ${c} ns` : ""}${h ? `; hit ratio ${h}%` : ""}`, results: [], steps: [] }, miss = (L + 1) * m;
  if (/without (?:a )?TLB/i.test(t)) { p.results.push(["Without TLB", `${miss} ns`]); p.steps.push(`Without TLB = ${L} page table access(es) + 1 data access = ${L + 1} × ${m} = ${miss} ns`); }
  if (c && h) { const e = (h / 100) * (c + m) + (1 - h / 100) * (c + miss); p.results.push([p.results.length ? "With TLB" : "Effective access time", `${r2(e)} ns`]); p.steps.push(`TLB hit: ${c} + ${m} = ${c + m} ns`, `TLB miss: ${c} + ${L + 1} × ${m} = ${c + miss} ns`, `Effective access time = ${h / 100} × ${c + m} + ${r2(1 - h / 100)} × ${c + miss} = ${r2(e)} ns`); }
  return p.results.length ? p : null;
}
export function fit(blocks: number[], req: number[], rule: "First" | "Best" | "Worst", reuse: boolean) {
  const left = [...blocks], used = blocks.map(() => false);
  const at = req.map((r) => { const ok = left.map((_, i) => i).filter((i) => left[i] >= r && (reuse || !used[i])); if (!ok.length) return -1; const i = rule === "First" ? ok[0] : ok.reduce((a, b) => (rule === "Best" ? left[b] < left[a] : left[b] > left[a]) ? b : a); left[i] -= r; used[i] = true; return i; });
  return { at, left };
}
function partitions(t: string): Part | null {
  const rules = (["First", "Best", "Worst"] as const).filter((r) => new RegExp(`${r}[\\s-]*fit`, "i").test(t)); if (!rules.length) return null;
  const ls = [...t.matchAll(/\d+\s*KB(?:\s*(?:,\s*(?:and\s+)?|and\s+)\d+\s*KB){2,}/gi)].map((m) => (m[0].match(/\d+/g) ?? []).map(Number)); if (ls.length !== 2) return null;
  const [b, r] = ls, p: Part = { solver: "Memory allocation", read: `blocks ${b.join(", ")} KB; requests ${r.join(", ")} KB in this order`, results: [], steps: [] };
  const tell = (x: ReturnType<typeof fit>) => r.map((n, i) => `${n} KB → ${x.at[i] < 0 ? "must wait" : `${b[x.at[i]]} KB block`}`).join(", ");
  for (const rule of rules) { const one = fit(b, r, rule, false), many = fit(b, r, rule, true), a = tell(one), c = tell(many); p.results.push([`${rule} fit`, a === c ? a : `${a} (one process per block); ${c} (if the leftover of a block can be used again)`]); p.steps.push(`${rule} fit: ${a}. Free space left: ${one.left.map((n, i) => `${b[i]} KB block ${n} KB`).join(", ")}`); if (a !== c) p.steps.push(`${rule} fit when the leftover of a block can be used again: ${c}`); }
  return p;
}
const UNIT: Record<string, number> = { "": 0, b: 0, byte: 0, bytes: 0, words: 0, k: 10, kb: 10, kw: 10, m: 20, mb: 20, g: 30, gb: 30 };
function addressing(t: string): Part | null {
  if (!/page size/i.test(t) || /multi-?\s?level|(?:two|three|2|3)[\s-]*level|segment|TLB/i.test(t) || !/number of (?:pages|frames)|how many pages|no\.? of (?:pages|frames)|bits/i.test(t)) return null;
  const pow = (m: RegExpMatchArray | null) => { if (!m) return null; const b = Math.log2(Number(m[1])) + (UNIT[(m[2] ?? "").toLowerCase()] ?? NaN); return Number.isInteger(b) ? b : null; };
  const off = pow(t.match(/page size\s*(?:of|is|=)?\s*(\d+)\s*(KB|KW|K|MB|B|bytes)?\b/i)), bits = (w: string) => { const m = t.match(new RegExp(`(\\d+)[\\s-]*bits?\\s+${w} address`, "i")) ?? t.match(new RegExp(`${w} address(?:es)?(?:\\s*space)?(?:\\s*(?:is|of|has|requires?|=|equal|to|lo))*\\s*(\\d+)[\\s-]*bits?`, "i")); return m ? Number(m[1]) : null; };
  let va = bits("(?:logical|virtual)"); const pages = pow(t.match(/(?:no\.?|number) of pages\s*(?:=|is|:)\s*(\d+)\s*(K|M)?\b/i)); let pa = bits("physical") ?? pow(t.match(/physical memory\s*(?:size\s*)?(?:of|is|=)\s*(\d+)\s*(KB|MB|GB)\b/i));
  if (off === null || (va === null) === (pages === null)) return null;
  const p: Part = { solver: "Paging address", read: `page size 2^${off}${va !== null ? `; logical address ${va} bits` : `; 2^${pages} pages`}${pa !== null ? `; physical address ${pa} bits` : ""}`, results: [], steps: [`Page size = 2^${off}, so the offset takes ${off} bits`] }, n = (b: number) => `2^${b} = ${(2 ** b).toLocaleString("en-US")}`;
  if (va === null) { va = pages! + off; p.results.push(["Logical address", `${va} bits`]); p.steps.push(`Logical address = page number bits + offset bits = ${pages} + ${off} = ${va} bits`); }
  else { if (va <= off) return null; p.results.push(["Pages", n(va - off)]); p.steps.push(`Pages = 2^${va} / 2^${off} = ${n(va - off)}`); }
  if (pa !== null && pa > off) { p.results.push(["Frames", n(pa - off)]); p.steps.push(`Frames = 2^${pa} / 2^${off} = ${n(pa - off)}, so a frame number takes ${pa - off} bits`); }
  return p;
}

export function solveExam(text: string): { solver: string; answer: string; steps: string[] } | null {
  const t = text.replace(/[₀-₉]/g, (c) => String(c.charCodeAt(0) - 0x2080)).replace(/\s+/g, " ");
  const parts = [paging, disk, scheduling, bankers, tlb, partitions, addressing].map((f) => f(t)).filter((x): x is Part => !!x); if (!parts.length) return null;
  const all = parts.flatMap((p) => p.results);
  return { solver: parts.map((p) => p.solver).join(" and "), answer: all.map(([n, a]) => `${n}: ${a}`).join("; "), steps: parts.flatMap((p) => [`Values read from the question: ${p.read}`, ...p.steps]) };
}
