// node tools/loadtest.mjs <url> <invite code> [students=100] [seconds=30]
// Signs up test students and has each browse like a person (a page every few seconds). Never point it at a site in use.
const [base, invite, n = "100", secs = "30"] = process.argv.slice(2);
if (!base || !invite) { console.error("Usage: node tools/loadtest.mjs <url> <invite> [students] [seconds]"); process.exit(2); }
const api = (path, o = {}) => fetch(base + "/api/v1" + path, { ...o, headers: { "content-type": "application/json", origin: base, ...(o.cookie && { cookie: o.cookie }) } });
const students = [];
for (let i = 0; i < +n; i += 10) await Promise.all(Array.from({ length: Math.min(10, n - i) }, async (_, k) => {
  const r = await api("/auth/register", { method: "POST", body: JSON.stringify({ email: `load-${Date.now()}-${i + k}@example.com`, name: "Load", password: "load-test-password", invite }) });
  if (r.ok) students.push(r.headers.getSetCookie()[0].split(";")[0]); else console.error("sign-up", r.status);
}));
const subject = (await (await api("/subjects", { cookie: students[0] })).json()).data.find((s) => s.code === "CSC2201").id;
const pages = ["/home", "/subjects", `/subjects/${subject}/resources?pageSize=200`, `/subjects/${subject}/questions?pageSize=25`, `/subjects/${subject}/analytics`, "/search?q=paging"];
const times = {}, failed = {}, end = Date.now() + secs * 1000;
await Promise.all(students.map(async (cookie) => {
  await new Promise((r) => setTimeout(r, Math.random() * 3000));
  while (Date.now() < end) {
    const p = pages[Math.floor(Math.random() * pages.length)], name = p.replace(subject, ":id").split("?")[0], t = performance.now();
    try { const r = await api(p, { cookie }); await r.arrayBuffer(); if (!r.ok) failed[r.status] = (failed[r.status] ?? 0) + 1; } catch { failed.network = (failed.network ?? 0) + 1; }
    (times[name] ??= []).push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 2000 + Math.random() * 3000));
  }
}));
const at = (a, q) => Math.round([...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * q)]), all = Object.values(times).flat();
console.log(`${students.length} students, ${all.length} requests, ${(all.length / secs).toFixed(0)}/s, median ${at(all, .5)} ms, 95th ${at(all, .95)} ms, failures ${JSON.stringify(failed)}`);
for (const [k, v] of Object.entries(times)) console.log(`  ${k.padEnd(28)} median ${at(v, .5)} ms, 95th ${at(v, .95)} ms`);
for (let i = 0; i < students.length; i += 10) await Promise.all(students.slice(i, i + 10).map((cookie) => api("/auth/me", { cookie, method: "DELETE", body: JSON.stringify({ password: "load-test-password" }) })));
