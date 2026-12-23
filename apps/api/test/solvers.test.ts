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
  it.each(["Explain FIFO page replacement.", "Calculate head movement using SCAN. The disk queue is 98, 183, 37 and the head is at 53.", "Processes arrive at time 0 with burst times 5, 3 and 1. Find the average waiting time using preemptive priority scheduling.", "Processes arrive at time 0 with burst times 5, 3 and 1. Find the average waiting time using Round Robin."])("%s", (q) => { expect(solve(q)).toBeNull(); });
  it("reads real exam wording", () => { expect(solve("A logical address space has 64 pages of 1024 bytes each mapped onto 32 frames. Calculate the number of bits in the logical address.")?.answer).toBe("16 bits"); });
});
it("every generated numerical parses back to the same answer", () => { const r = rng(7); for (const s of SOLVERS) for (let i = 0; i < 25; i++) { const v = variant(s, r, new Set())!; expect(v, s.id).toBeTruthy(); expect(solve(v.text)?.answer, v.text).toContain(v.answer); } });

describe("exam wording: several algorithms and tables", () => {
  const a = (q: string) => solve(q)?.answer;
  it("disk (Silberschatz: head 53, towards 0)", () => {
    const q = "A disk has cylinders numbered from 0 to 199. The queue is 98, 183, 37, 122, 14, 124, 65, 67 and the head is at 53, moving towards lower numbers. Find the head movement for FCFS, SSTF, SCAN and LOOK.";
    expect(a(q)).toBe("FCFS: 640 cylinders; SSTF: 236 cylinders; SCAN: 236 cylinders; LOOK: 208 cylinders");
    expect(a(q.replace("SCAN and LOOK", "C-SCAN and C-LOOK").replace("lower", "higher"))).toBe("FCFS: 640 cylinders; SSTF: 236 cylinders; C-SCAN: 382 cylinders (183 if the return jump is not counted); C-LOOK: 322 cylinders (153 if the return jump is not counted)");
  });
  it("page replacement (Silberschatz, 20 references)", () => expect(a("Reference string: 7, 0, 1, 2, 0, 3, 0, 4, 2, 3, 0, 3, 2, 1, 2, 0, 1, 7, 0, 1. Find page faults for LRU, FIFO and Optimal replacement with three frames.")).toBe("FIFO: 15 page faults; LRU: 12 page faults; Optimal: 9 page faults"));
  it("CPU scheduling from a table with arrivals", () => {
    expect(a("Process Arrival Time Burst Time P1 0 8 P2 1 4 P3 2 9 P4 3 5 Find the average waiting time using SRTF and SJF.")).toBe("SJF (non-preemptive): average waiting time 7.75 ms; SRTF (preemptive SJF): average waiting time 6.5 ms");
    expect(a("All processes arrive at time 0. Process Burst Time Priority P1 10 3 P2 1 1 P3 2 4 P4 1 5 P5 5 2 Find the average waiting time using priority scheduling (a smaller number implies higher priority).")).toBe("Priority (non-preemptive): average waiting time 8.2 ms");
  });
  it("Banker's algorithm (Silberschatz)", () => {
    const q = "Apply Banker's algorithm. Process Allocation Max Available P0 0 1 0 7 5 3 3 3 2 P1 2 0 0 3 2 2 P2 3 0 2 9 0 2 P3 2 1 1 2 2 2 P4 0 0 2 4 3 3 Is the system in a safe state? ";
    expect(a(q)).toMatch(/^System: safe state, sequence P1 → P3 → P4 → P0 → P2$/);
    expect(a(q + "If a request from P1 arrives for (1, 0, 2), can it be granted?")).toContain("can be granted");
    expect(a(q + "If a request from P0 arrives for (0, 4, 0), can it be granted?")).toContain("cannot be granted now");
    expect(a(q.replace("7 5 3 3 3 2", "7 0 3 3 3 2"))).toBeUndefined(); // maximum below allocation: misread
  });
  it("memory", () => {
    expect(a("A TLB access takes 20 ns and a memory access takes 100 ns. Find the effective access time if the hit ratio is 80%.")).toBe("Effective access time: 140 ns");
    expect(a("A system has a logical address space of 32 bits, page size of 4 KB and physical memory of 1 GB. Find the number of pages and number of frames.")).toBe("Pages: 2^20 = 1,048,576; Frames: 2^18 = 262,144");
    expect(a("Partitions of 100 KB, 500 KB, 200 KB, 300 KB and 600 KB are free. Place processes of 212 KB, 417 KB, 112 KB and 426 KB using best fit.")).toBe("Best fit: 212 KB → 300 KB block, 417 KB → 500 KB block, 112 KB → 200 KB block, 426 KB → 600 KB block");
  });
  it.each(["The disk queue is 70, 25, 150, 175, 85 and the head starts at position $5. Use SSTF.", "Process Burst Time Arrival Time P1 4 0 P3 5 1 P4 2 2 Find the average waiting time using FCFS.", "Reference string 1, 2, 3, 4, 1, $2, 5 with 3 frames. Find page faults using LRU."])("refuses unreadable values: %s", (q) => expect(solve(q)).toBeNull());
});
