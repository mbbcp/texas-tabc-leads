// Mocked end-to-end test for statewide free samples. No network or real email.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { STATES } from "./lib/states-meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const summary = JSON.parse(fs.readFileSync(path.join(root, "site/data/states-summary.json"), "utf8"));
let source = fs.readFileSync(path.join(root, "functions/api/sample-lead.ts"), "utf8");
source = stripTypeScriptTypes(source).replace(
  /["']\.\.\/\.\.\/scripts\/lib\/states-meta\.mjs["']/,
  JSON.stringify(pathToFileURL(path.join(root, "scripts/lib/states-meta.mjs")).href),
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "statewide-sample-"));
const modPath = path.join(tmp, "sample-lead.mjs");
fs.writeFileSync(modPath, source);
const { onRequestPost } = await import(pathToFileURL(modPath).href);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let data = summary;
let emails = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u === "https://resend.test/emails") { emails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
  throw new Error("Unexpected fetch: " + u);
};
const env = {
  ASSETS: { fetch: async () => new Response(JSON.stringify(data), { status: 200 }) },
  RESEND_API_KEY: "test", RESEND_API_URL: "https://resend.test/emails",
  SITE_URL: "https://liquorpermitleads.com",
};
async function request(body) {
  emails = [];
  const res = await onRequestPost({
    request: new Request("https://liquorpermitleads.com/api/sample-lead", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "test@example.com", ...body }),
    }),
    env,
  });
  const result = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result));
  assert.equal(result.emailed, true);
  assert.equal(emails.length, 1);
  const html = emails[0].html;
  const part = html.split("<h3>Redacted sample rows</h3>")[1];
  const table = part ? part.split("</table>")[0] : "";
  const rows = table.split("<tr>").slice(1).filter((tr) => tr.startsWith("<td>")).map((tr) => tr.split("</td><td>").map((c) => c.replace(/^<td>/, "").replace(/<\/td><\/tr>.*$/, "")));
  return { html, rows, table, subject: emails[0].subject };
}

const view = (r) => [r.name, r.permitType, r.city || r.area || "–", r.status].map(esc);
let cases = 0;
try {
  for (const st of STATES) {
    const d = summary.states[st.code];
    const plain = await request({ state: st.code });
    assert.deepEqual(plain.rows, (d.samples || []).slice(0, 5).map(view), st.code + " unchanged statewide sample");
    if (plain.rows.length) assert.ok(plain.table.includes("<th>Town / city</th>"));
    const pool = [...(d.samples || []), ...Object.values(d.metros || {}).flatMap((m) => m.samples || [])];
    const unique = new Set(pool.map((r) => JSON.stringify([r.name, r.permitType, r.city, r.area, r.status, r.date]))).size;
    for (const m of st.metros) {
      const got = await request({ state: st.code, origin: m.slug });
      const label = st.code + "/" + m.slug;
      assert.ok(got.html.includes("<strong>" + esc(st.name) + " statewide:</strong>"), label);
      assert.ok(got.subject.includes(st.name + " statewide"), label);
      assert.equal(got.rows.length, Math.min(5, unique), label + " row count");
      const areas = new Set(m.areas.map((a) => a.toLowerCase()));
      const flags = got.rows.map((row) => {
        const matches = pool.filter((r) => JSON.stringify(view(r)) === JSON.stringify(row));
        assert.ok(matches.length, label + " row comes from statewide public redacted pool");
        return matches.some((r) => areas.has(String(r.area || "").toLowerCase()));
      });
      const firstRest = flags.indexOf(false);
      if (firstRest >= 0) assert.ok(flags.slice(firstRest).every((x) => !x), label + " metro rows first");
      const md = d.metros[m.slug];
      if ((md?.samples || []).length) assert.equal(flags[0], true, label + " starts with metro");
      if (md.count > 0 && d.count > md.count) {
        const line = md.count.toLocaleString("en-US") + " in " + esc(md.name) + " shown first, plus " + (d.count - md.count).toLocaleString("en-US") + " more across " + esc(st.name) + ", all included in the " + esc(st.name) + " plan.";
        assert.ok(got.html.includes(line), label + " computed line");
        assert.ok(flags.includes(false) || pool.every((r) => areas.has(String(r.area || "").toLowerCase())), label + " includes rest of state");
      }
      assert.ok(got.table.includes("<th>Town / city</th>") || got.rows.length === 0);
      cases++;
    }
  }

  const legacy = await request({ state: "CT", metro: "hartford" });
  const current = await request({ state: "CT", origin: "hartford" });
  assert.equal(legacy.html, current.html);
  const invalid = await request({ state: "CT", origin: "<script>alert(1)</script>" });
  assert.ok(invalid.html.includes("Connecticut statewide"));
  assert.ok(!invalid.html.includes("<script>"));
  const mismatch = await request({ state: "NY", origin: "hartford" });
  assert.ok(mismatch.html.includes("New York statewide"));
  assert.ok(!mismatch.html.includes("shown first"));
  const all = await request({ state: "ALL", origin: "hartford" });
  assert.ok(!all.html.includes("shown first"));

  data = structuredClone(summary);
  data.states.CT.metros.hartford.count = 0;
  data.states.CT.metros.hartford.samples = [];
  const empty = await request({ state: "CT", origin: "hartford" });
  assert.equal(empty.rows.length, 5);
  assert.ok(empty.html.includes("No leads in Hartford"));
  console.log("statewide sample tests OK: " + STATES.length + " states, " + cases + " metros, legacy, invalid, and all-states cases");
} finally {
  globalThis.fetch = originalFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
}
