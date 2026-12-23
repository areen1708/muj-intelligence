import { describe, expect, it } from "vitest";
import { headMovement, knapsack, lcs, matrixChain, pageFaults, rng, schedule, solve, SOLVERS, variant } from "../src/services/solvers.ts";

const REF = [7, 0, 1, 2, 0, 3, 0, 4, 2, 3, 0, 3, 2, 1, 2, 0, 1, 7, 0, 1];
describe("solvers against published textbook results", () => {
  it("page replacement (Silberschatz, 3 frames)", () => { expect(["FIFO", "LRU", "OPTIMAL"].map((a: any) => pageFaults(REF, 3, a).faults)).toEqual([15, 12, 9]); });
  it("shows Belady's anomaly", () => { const r = [1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5]; expect([pageFaults(r, 3, "FIFO").faults, pageFaults(r, 4, "FIFO").faults]).toEqual([9, 10]); });
  it("scheduling", () => { const avg = (x: number[]) => x.reduce((a, b) => a + b) / x.length; expect(avg(schedule([24, 3, 3], "FCFS").wait)).toBe(17); expect(avg(schedule([6, 8, 7, 3], "SJF").wait)).toBe(7); expect(avg(schedule([24, 3, 3], "RR", 4).wait)).toBeCloseTo(5.667, 2); });
  it("disk", () => { const q = [98, 183, 37, 122, 14, 124, 65, 67]; expect([headMovement(q, 53, "FCFS").total, headMovement(q, 53, "SSTF").total]).toEqual([640, 236]); });
  it("dynamic programming (CLRS)", () => { expect(matrixChain([30, 35, 15, 5, 10, 20, 25]).cost).toBe(15125); expect(lcs("ABCBDAB", "BDCABA").s).toHaveLength(4); expect(knapsack([1, 2, 3], [60, 100, 120], 5)).toMatchObject({ best: 220, items: [2, 3] }); });
  it("subnetting", () => { const s = solve("Divide the network 192.168.1.0/24 into 4 subnets.")!; expect(s.answer).toBe("/26, 62 usable hosts per subnet"); expect(s.steps.join()).toContain("192.168.1.129 to 192.168.1.190"); });
});
describe("solve() refuses what it cannot do exactly", () => {
  it.each(["Explain FIFO page replacement.", "Calculate head movement using SCAN. The disk queue is 98, 183, 37 and the head is at 53.", "Processes with burst times 5, 3, 1 arrive at times 0, 1, 2. Find the average waiting time using SJF.", "Processes arrive at time 0 with burst times 5, 3 and 1. Find the average waiting time using preemptive priority scheduling.", "Compare FIFO and LRU page replacement for the reference string 1, 2, 3, 4, 1, 2 with 3 frames.", "Processes arrive at time 0 with burst times 5, 3 and 1. Find the average waiting time using Round Robin."])("%s", (q) => { expect(solve(q)).toBeNull(); });
  it("reads real exam wording", () => { expect(solve("A logical address space has 64 pages of 1024 bytes each mapped onto 32 frames. Calculate the number of bits in the logical address.")?.answer).toBe("16 bits"); });
});
it("every generated numerical parses back to the same answer", () => { const r = rng(7); for (const s of SOLVERS) for (let i = 0; i < 25; i++) { const v = variant(s, r, new Set())!; expect(v, s.id).toBeTruthy(); expect(solve(v.text)?.answer, v.text).toBe(v.answer); } });
