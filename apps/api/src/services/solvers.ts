/** Exact solvers for common numerical templates. They read values from the question text, produce worked steps,
 *  and generate fresh variants, so generated practice always has a verified answer. */
import { solveExam } from "./examsolver.ts";
export interface Solved { answer: string; steps: string[] }
export interface Solver { id: string; topicKeys: string[]; name: string; parse(t: string): any | null; solve(p: any): Solved; make(r: () => number): { text: string; params: any } }

const pick = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)];
const ints = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
/** The first list of three or more numbers after a keyword: "burst times 24, 3 and 3 ms". */
const listAfter = (t: string, rx: RegExp) => { const m = t.match(new RegExp(rx.source + String.raw`[^\d]{0,40}?((?:\d+\s*(?:,|and|&)\s*(?:and\s*)?)+\d+)`, "i")); return m ? ints(m[m.length - 1]) : null; };
const some = (r: () => number, n: number, lo: number, hi: number) => Array.from({ length: n }, () => lo + Math.floor(r() * (hi - lo + 1)));
const words = (a: (string | number)[]) => a.slice(0, -1).join(", ") + " and " + a.at(-1);
const r2 = (x: number) => String(Math.round(x * 100) / 100);

export function pageFaults(ref: number[], frames: number, algo: "FIFO" | "LRU" | "OPTIMAL") {
  const mem: { p: number; in: number; used: number }[] = [], rows: string[] = []; let faults = 0;
  ref.forEach((p, i) => {
    const hit = mem.find((m) => m.p === p);
    if (hit) { hit.used = i; rows.push(`${p}: hit, frames [${mem.map((m) => m.p).join(" ")}]`); return; }
    faults++; let out = "";
    if (mem.length < frames) mem.push({ p, in: i, used: i });
    else {
      const next = (x: number) => { const k = ref.indexOf(x, i + 1); return k < 0 ? Infinity : k; };
      const v = mem.reduce((a, m) => (algo === "FIFO" ? m.in < a.in : algo === "LRU" ? m.used < a.used : next(m.p) > next(a.p) || (next(m.p) === next(a.p) && m.in < a.in)) ? m : a);
      out = `, replaces ${v.p}`; mem[mem.indexOf(v)] = { p, in: i, used: i };
    }
    rows.push(`${p}: page fault ${faults}${out}, frames [${mem.map((m) => m.p).join(" ")}]`);
  });
  return { faults, rows };
}
export function schedule(burst: number[], algo: "FCFS" | "SJF" | "RR", q = 0) {
  const order = burst.map((_, i) => i), gantt: [number, number, number][] = [], done: number[] = []; let t = 0;
  if (algo === "SJF") order.sort((a, b) => burst[a] - burst[b] || a - b);
  if (algo !== "RR") for (const i of order) { gantt.push([i, t, (t += burst[i])]); done[i] = t; }
  else { const left = [...burst], queue = [...order]; while (queue.length) { const i = queue.shift()!, d = Math.min(q, left[i]); gantt.push([i, t, (t += d)]); left[i] -= d; if (left[i]) queue.push(i); else done[i] = t; } }
  return { gantt, wait: burst.map((b, i) => done[i] - b), turn: done };
}
export function headMovement(queue: number[], head: number, algo: "FCFS" | "SSTF") {
  const left = [...queue], path = [head]; let total = 0;
  while (left.length) { const at = path.at(-1)!, n = algo === "FCFS" ? left[0] : left.reduce((a, x) => (Math.abs(x - at) < Math.abs(a - at) ? x : a)); left.splice(left.indexOf(n), 1); total += Math.abs(n - at); path.push(n); }
  return { path, total };
}
export function knapsack(w: number[], v: number[], W: number) {
  const n = w.length, dp = Array.from({ length: n + 1 }, () => new Array<number>(W + 1).fill(0));
  for (let i = 1; i <= n; i++) for (let c = 0; c <= W; c++) dp[i][c] = Math.max(dp[i - 1][c], w[i - 1] <= c ? dp[i - 1][c - w[i - 1]] + v[i - 1] : 0);
  const items: number[] = []; for (let i = n, c = W; i > 0; i--) if (dp[i][c] !== dp[i - 1][c]) { items.unshift(i); c -= w[i - 1]; }
  return { dp, best: dp[n][W], items };
}
export function lcs(a: string, b: string) {
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) L[i][j] = a[i - 1] === b[j - 1] ? L[i - 1][j - 1] + 1 : Math.max(L[i - 1][j], L[i][j - 1]);
  let s = ""; for (let i = a.length, j = b.length; i && j; ) if (a[i - 1] === b[j - 1]) { s = a[i - 1] + s; i--; j--; } else if (L[i - 1][j] >= L[i][j - 1]) i--; else j--;
  return { L, s };
}
export function matrixChain(d: number[]) {
  const n = d.length - 1, m = Array.from({ length: n }, () => new Array<number>(n).fill(0)), k = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let len = 2; len <= n; len++) for (let i = 0; i + len <= n; i++) { const j = i + len - 1; m[i][j] = Infinity; for (let x = i; x < j; x++) { const c = m[i][x] + m[x + 1][j] + d[i] * d[x + 1] * d[j + 1]; if (c < m[i][j]) { m[i][j] = c; k[i][j] = x; } } }
  const show = (i: number, j: number): string => (i === j ? `A${i + 1}` : `(${show(i, k[i][j])} ${show(k[i][j] + 1, j)})`);
  return { m, cost: m[0][n - 1], order: show(0, n - 1) };
}
const ip = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
const schedAlgo = (t: string) => (/round\s*-?\s*robin|\bRR\b/i.test(t) ? "RR" : /preemptive|SRTF|priority/i.test(t) && !/non-?\s?preemptive/i.test(t) ? null : /\bSJF\b|shortest job/i.test(t) ? "SJF" : /\bFCFS\b|first come/i.test(t) ? "FCFS" : null);
const one = (hits: (string | false)[]) => { const h = hits.filter(Boolean) as string[]; return h.length === 1 ? h[0] : null; };

export const SOLVERS: Solver[] = [
  {
    id: "page-faults", name: "Page replacement", topicKeys: ["page replacement policy"],
    parse(t) {
      if (!/page faults?|page replacement/i.test(t) || !/reference string|string/i.test(t)) return null;
      const algo = one([/\bFIFO\b/i.test(t) && "FIFO", /\bLRU\b|least recently/i.test(t) && "LRU", /\boptimal\b|\bOPT\b/i.test(t) && "OPTIMAL"]), f = t.match(/(\d+)\s*(?:page\s*)?frames/i), ref = listAfter(t, /string/);
      return algo && f && ref && ref.length >= 5 && Number(f[1]) > 0 ? { algo, frames: Number(f[1]), ref } : null;
    },
    solve({ algo, frames, ref }) { const x = pageFaults(ref, frames, algo); return { answer: String(x.faults), steps: [`${algo} with ${frames} empty frames. Process the references in order:`, ...x.rows, `Total page faults = ${x.faults} out of ${ref.length} references`] }; },
    make(r) { const p = { algo: pick(r, ["FIFO", "LRU", "OPTIMAL"]), frames: pick(r, [3, 4]), ref: some(r, 12, 0, 6) }; return { params: p, text: `Find the number of page faults using ${p.algo === "OPTIMAL" ? "optimal" : p.algo} page replacement for the reference string ${p.ref.join(", ")} with ${p.frames} frames.` }; },
  },
  {
    id: "cpu-scheduling", name: "CPU scheduling", topicKeys: ["schedul algorithm"],
    parse(t) {
      const algo = schedAlgo(t), burst = listAfter(t, /burst times?/); if (!algo || !burst || burst.length > 8) return null;
      if (!/arrive\s+(?:\w+\s+){0,3}at time 0|same time|arrival time (?:is )?0/i.test(t)) return null; // staggered arrivals are not supported, so do not guess
      const q = t.match(/quantum\D{0,12}(\d+)/i) ?? t.match(/time slice\D{0,12}(\d+)/i); if (algo === "RR" && !q) return null;
      const want = one([/waiting time/i.test(t) && "waiting", /turn\s?-?around time/i.test(t) && "turnaround"]); return want ? { algo, burst, q: q ? Number(q[1]) : 0, want } : null;
    },
    solve({ algo, burst, q, want }) {
      const x = schedule(burst, algo, q), v = want === "waiting" ? x.wait : x.turn, sum = v.reduce((a, b) => a + b, 0);
      return { answer: `${r2(sum / v.length)} ms`, steps: [`${algo === "RR" ? `Round Robin, quantum ${q} ms` : algo}, all processes arrive at time 0`, "Gantt chart: " + x.gantt.map(([i, a, b]) => `P${i + 1} (${a}-${b})`).join(", "), want === "waiting" ? "Waiting time = Completion time - Burst time" : "Turnaround time = Completion time - Arrival time", ...v.map((w, i) => `P${i + 1}: ${want === "waiting" ? `${x.turn[i]} - ${burst[i]} = ${w}` : w} ms`), `Average = ${sum} / ${v.length} = ${r2(sum / v.length)} ms`] };
    },
    make(r) { const algo = pick(r, ["FCFS", "SJF", "RR"]), p = { algo, burst: some(r, pick(r, [3, 4]), 2, 14), q: algo === "RR" ? pick(r, [2, 3, 4]) : 0, want: pick(r, ["waiting", "turnaround"]) }; return { params: p, text: `Processes arrive at time 0 with burst times ${words(p.burst)} ms. Calculate the average ${p.want} time using ${algo === "RR" ? `Round Robin with time quantum ${p.q} ms` : `${algo} scheduling`}.` }; },
  },
  {
    id: "disk", name: "Disk scheduling", topicKeys: ["disk schedul algorithm"],
    parse(t) {
      const algo = one([/\bSSTF\b|shortest seek/i.test(t) && "SSTF", /\bFCFS\b/i.test(t) && "FCFS", /\bC?-?(SCAN|LOOK)\b/i.test(t) && "SCAN"]); if (!algo || algo === "SCAN") return null; // SCAN needs the disk size and direction
      const h = t.match(/head\D{0,25}(\d+)/i), queue = listAfter(t, /(?:queue|requests?)/); return h && queue ? { algo, head: Number(h[1]), queue } : null;
    },
    solve({ algo, head, queue }) { const x = headMovement(queue, head, algo); return { answer: `${x.total} cylinders`, steps: [`${algo} order: ${x.path.join(" → ")}`, `Movements: ${x.path.slice(1).map((p, i) => `|${p} - ${x.path[i]}| = ${Math.abs(p - x.path[i])}`).join(", ")}`, `Total head movement = ${x.total} cylinders`] }; },
    make(r) { const p = { algo: pick(r, ["SSTF", "FCFS"]), head: 20 + Math.floor(r() * 140), queue: [...new Set(some(r, 8, 1, 199))] }; return { params: p, text: `The disk queue is ${p.queue.join(", ")} and the head is at ${p.head}. Calculate the total head movement using ${p.algo}.` }; },
  },
  {
    id: "address-bits", name: "Logical address size", topicKeys: ["pag"],
    parse(t) { if (!/bits/i.test(t) || !/logical address/i.test(t) || /physical address\?*\s*$/i.test(t)) return null; const m = t.match(/(\d+)\s*pages\s*(?:of|with|,)?\s*(?:size\s*)?(\d+)\s*(KB|bytes|words)?/i); if (!m) return null; const pages = Number(m[1]), size = Number(m[2]) * (/kb/i.test(m[3] ?? "") ? 1024 : 1); return Number.isInteger(Math.log2(pages)) && Number.isInteger(Math.log2(size)) ? { pages, size } : null; },
    solve({ pages, size }) { const a = Math.log2(pages), b = Math.log2(size); return { answer: `${a + b} bits`, steps: [`Page number bits = log2(${pages}) = ${a}`, `Offset bits = log2(${size}) = ${b}`, `Logical address = ${a} + ${b} = ${a + b} bits`] }; },
    make(r) { const p = { pages: pick(r, [16, 32, 64, 128, 256]), size: pick(r, [512, 1024, 2048, 4096]) }; return { params: p, text: `A logical address space has ${p.pages} pages of ${p.size} bytes each. Calculate the number of bits in the logical address.` }; },
  },
  {
    id: "knapsack-01", name: "0/1 knapsack (dynamic programming)", topicKeys: ["0 1 knapsack problem", "0 1 knapsack using branch and bound"],
    parse(t) { if (!/0\s*[/-]\s*1\s*knapsack/i.test(t)) return null; const w = listAfter(t, /weights?/), v = listAfter(t, /(?:profits?|values?)/), c = t.match(/capacity\D{0,15}(\d+)/i); return w && v && c && w.length === v.length && w.length <= 10 && Number(c[1]) <= 500 ? { w, v, W: Number(c[1]) } : null; },
    solve({ w, v, W }) { const x = knapsack(w, v, W); return { answer: `Maximum profit ${x.best}, items ${x.items.join(", ") || "none"}`, steps: ["K[i, c] = max(K[i-1, c], v[i] + K[i-1, c - w[i]]) when w[i] ≤ c, otherwise K[i-1, c]", ...(W <= 15 ? x.dp.map((row, i) => `Row ${i}: ${row.join(" ")}`) : []), `Trace back from K[${w.length}, ${W}]: items ${x.items.join(", ") || "none"}, total weight ${x.items.reduce((a, i) => a + w[i - 1], 0)}`, `Maximum profit = ${x.best}`] }; },
    make(r) { const n = pick(r, [3, 4]), p = { w: some(r, n, 1, 6), v: some(r, n, 2, 15), W: 6 + Math.floor(r() * 5) }; return { params: p, text: `Solve the 0/1 knapsack problem for weights ${p.w.join(", ")}, profits ${p.v.join(", ")} and capacity ${p.W}.` }; },
  },
  {
    id: "lcs", name: "Longest common subsequence", topicKeys: ["longest common subsequenc"],
    parse(t) { if (!/\bLCS\b|longest common subsequence/i.test(t)) return null; const m = t.replace(/\bLCS\b/g, "").match(/\b([A-Z]{3,15})\b\W+(?:and|,|&)\s*\W*([A-Z]{3,15})\b/); return m ? { a: m[1], b: m[2] } : null; },
    solve({ a, b }) { const x = lcs(a, b); return { answer: `Length ${x.s.length}, for example ${x.s || "(empty)"}`, steps: ["L[i, j] = L[i-1, j-1] + 1 if the characters match, otherwise max(L[i-1, j], L[i, j-1])", ...x.L.slice(1).map((row, i) => `${a[i]}: ${row.join(" ")}`), `LCS length = ${x.s.length}; trace back gives ${x.s}. Other sequences of the same length may also be valid.`] }; },
    make(r) { const f = (n: number) => some(r, n, 0, 3).map((x) => "ABCD"[x]).join(""), p = { a: f(6), b: f(5) }; return { params: p, text: `Find the longest common subsequence of ${p.a} and ${p.b}.` }; },
  },
  {
    id: "matrix-chain", name: "Matrix chain multiplication", topicKeys: ["matrix chain multiplication"],
    parse(t) { if (!/matrix chain|multiplying matrices/i.test(t)) return null; const d = listAfter(t, /dimensions?/); return d && d.length >= 3 && d.length <= 9 ? { d } : null; },
    solve({ d }) { const x = matrixChain(d), n = d.length - 1; return { answer: `${x.cost} scalar multiplications, ${x.order}`, steps: ["m[i, j] = min over k of m[i, k] + m[k+1, j] + p(i-1) p(k) p(j)", ...Array.from({ length: n - 1 }, (_, l) => `Chains of length ${l + 2}: ` + Array.from({ length: n - l - 1 }, (_, i) => `m[${i + 1},${i + l + 2}] = ${x.m[i][i + l + 1]}`).join(", ")), `Optimal order ${x.order} with ${x.cost} scalar multiplications`] }; },
    make(r) { const p = { d: some(r, pick(r, [4, 5]), 2, 8).map((x) => x * 5) }; return { params: p, text: `Use matrix chain multiplication to find the minimum number of scalar multiplications for matrices with dimensions ${p.d.join(", ")}.` }; },
  },
  {
    id: "subnet", name: "Subnetting", topicKeys: ["subnet"],
    parse(t) { const m = t.match(/(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*(\d{1,2})/), n = t.match(/(\d+)\s*(?:equal\s*)?subnets/i); if (!m || !n) return null; const o = m[1].split(".").map(Number), need = Number(n[1]), pre = Number(m[2]); return o.every((x) => x < 256) && need >= 2 && need <= 16 && pre + Math.ceil(Math.log2(need)) <= 30 ? { ip: ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0, pre, need } : null; },
    solve({ ip: base, pre, need }) { const b = Math.ceil(Math.log2(need)), np = pre + b, size = 2 ** (32 - np), net = Math.floor(base / 2 ** (32 - pre)) * 2 ** (32 - pre); return { answer: `/${np}, ${size - 2} usable hosts per subnet`, steps: [`Borrow ${b} bit(s) because 2^${b} = ${2 ** b} ≥ ${need}`, `New prefix = /${np}, mask = ${ip((2 ** 32 - size) >>> 0)}`, `Addresses per subnet = 2^${32 - np} = ${size}, usable = ${size - 2}`, ...Array.from({ length: need }, (_, i) => `Subnet ${i + 1}: ${ip(net + i * size)}/${np}, hosts ${ip(net + i * size + 1)} to ${ip(net + (i + 1) * size - 2)}, broadcast ${ip(net + (i + 1) * size - 1)}`)] }; },
    make(r) { const p = { ip: ((192 << 24) | (168 << 16) | (Math.floor(r() * 200) << 8)) >>> 0, pre: 24, need: pick(r, [2, 4, 8]) }; return { params: p, text: `Divide the network ${ip(p.ip)}/24 into ${p.need} subnets. Give the address range of each subnet.` }; },
  },
];

export function solve(text: string): (Solved & { solver: string }) | null {
  const exam = solveExam(text); if (exam) return exam;
  // The exam solver checks that every value is readable; when it declines one of its own topics, nothing else may guess.
  for (const s of SOLVERS) { if (["Page replacement", "CPU scheduling", "Disk scheduling"].includes(s.name)) continue; const p = s.parse(text); if (p) return { ...s.solve(p), solver: s.name }; }
  return null;
}
export function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** A new question for this template whose text parses back to the same parameters, i.e. it is solvable as written. */
export function variant(s: Solver, r: () => number, avoid: Set<string>) {
  for (let i = 0; i < 40; i++) {
    const v = s.make(r); if (avoid.has(v.text)) continue;
    const p = s.parse(v.text); if (!p || s.solve(p).answer !== s.solve(v.params).answer) continue;
    avoid.add(v.text); return { text: v.text, ...s.solve(p) };
  }
  return null;
}
