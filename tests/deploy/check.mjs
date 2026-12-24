// Checks a running deployment from outside, with one synthetic paper. Used by CI after `docker compose up`.
// CHECK_URL, ADMIN_EMAIL, ADMIN_PASSWORD, SIGNUP_CODE. It leaves a test account and a paper behind: do not run it against a real installation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
const { CHECK_URL: BASE, ADMIN_EMAIL, ADMIN_PASSWORD, SIGNUP_CODE } = process.env, API = `${BASE}/api/v1`, ok = (m) => console.log(`ok  ${m}`);
class Client {
  cookie = "";
  async call(method, url, body) {
    const form = body instanceof FormData, r = await fetch(url.startsWith("http") ? url : API + url, { method, redirect: "manual", headers: { cookie: this.cookie, ...(body && !form ? { "content-type": "application/json" } : {}) }, body: body && !form ? JSON.stringify(body) : body });
    const set = r.headers.getSetCookie()[0]; if (set) { this.cookie = set.split(";")[0]; this.flags = set; }
    const data = Buffer.from(await r.arrayBuffer()); let json; try { json = JSON.parse(data); } catch { /* a file */ }
    return { status: r.status, headers: r.headers, data, json };
  }
}
const admin = new Client(), nobody = new Client(), student = new Client();

const home = await nobody.call("GET", BASE + "/"); assert.equal(home.status, 200); assert.match(home.headers.get("strict-transport-security") ?? "", /max-age/); assert.match(home.headers.get("x-robots-tag") ?? "", /noindex/); assert.match(home.headers.get("content-security-policy") ?? "", /default-src 'self'/);
const plain = await fetch(BASE.replace("https:", "http:"), { redirect: "manual" }); assert.ok(plain.status >= 301 && plain.status <= 308); ok("the app is served over HTTPS only, with security headers");

assert.equal((await admin.call("POST", "/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).status, 200); assert.match(admin.flags, /HttpOnly; Secure; SameSite=Lax/i); ok("the administrator signs in; the cookie is Secure and HttpOnly");
const subject = (await admin.call("GET", "/subjects")).json.data.find((s) => s.code === "CSC2201").id, f = new FormData();
f.set("subjectId", subject); f.set("category", "PYQ"); f.set("visibility", "PUBLIC"); f.set("files", new Blob([readFileSync(path.resolve(import.meta.dirname, "../fixtures/generated/CSC2201_ETE_2024-25.pdf"))]), "ETE_2024-25.pdf");
const id = (await admin.call("POST", "/uploads", f)).json.data[0].resourceId; let doc;
for (let i = 0; i < 90; i++) { doc = (await admin.call("GET", `/documents/${id}`)).json.data; if (doc.currentVersion || doc.versions[0].status === "FAILED") break; await new Promise((r) => setTimeout(r, 1000)); }
assert.equal(doc.currentVersion?.status, "READY"); ok("an uploaded paper is processed");

const spec = (await nobody.call("GET", `${BASE}/api/openapi.json`)).json; let n = 0;
for (const [p, methods] of Object.entries(spec.paths)) for (const [m, s] of Object.entries(methods)) if (s.security?.length !== 0) { const r = await nobody.call(m.toUpperCase(), BASE + p.replace(/{\w+}/g, "1")); assert.equal(r.status, 401, `${m} ${p} answered ${r.status}`); n++; }
assert.ok(n > 100); for (const q of ["", "?original=true"]) assert.equal((await nobody.call("GET", `/documents/${id}/file${q}`)).status, 401);
for (const p of ["/storage/", "/versions/", "/.env"]) assert.match((await nobody.call("GET", BASE + p)).data.toString(), /id="root"/); ok(`without an account all ${n} endpoints and both forms of the paper are refused`);

const me = { email: `check-${Date.now()}@example.com`, name: "Check", password: "a-long-password" };
for (const invite of [undefined, "wrong-invite-code"]) assert.equal((await student.call("POST", "/auth/register", { ...me, invite })).status, 403);
assert.equal((await student.call("POST", "/auth/register", { ...me, invite: SIGNUP_CODE })).status, 200); assert.equal((await student.call("GET", `/documents/${id}/file`)).data.subarray(0, 5).toString(), "%PDF-"); assert.equal((await student.call("GET", "/admin/users")).status, 403); ok("only an invited student gets an account, can read, and cannot administer");

let tries = 0; while (tries < 40 && (await nobody.call("POST", "/auth/login", { email: ADMIN_EMAIL, password: `wrong-${tries}` })).status !== 429) tries++; assert.ok(tries <= 20); ok(`password guessing is stopped after ${tries} tries`);
