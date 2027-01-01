// Offline tests for sample attribution, internal notifications, and sample fixes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSampleEndpoint } from "./lib/load-sample-test.mjs";
import { STATES } from "./lib/states-meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { onRequestPost, classifyChannel, readAttribution, tmp } = await loadSampleEndpoint();
const summary = JSON.parse(fs.readFileSync(path.join(root, "site/data/states-summary.json"), "utf8"));
let data = structuredClone(summary);
let inserts = [], emails = [], failMigration = false;
const originalFetch = globalThis.fetch, originalError = console.error;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u === "https://supabase.test/rest/v1/sample_leads") {
    const record = JSON.parse(init.body);
    inserts.push(record);
    if (failMigration && "channel" in record) return new Response(JSON.stringify({ code: "PGRST204", message: "Could not find the 'channel' column of 'sample_leads' in the schema cache" }), { status: 400 });
    return new Response(null, { status: 201 });
  }
  if (u === "https://resend.test/emails") { emails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
  throw new Error("Unexpected fetch: " + u);
};
const env = {
  ASSETS: { fetch: async () => new Response(JSON.stringify(data)) },
  SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "test",
  RESEND_API_KEY: "test", RESEND_API_URL: "https://resend.test/emails",
  LEAD_NOTIFY_EMAIL: "internal@example.com", SITE_URL: "https://liquorpermitleads.com",
};
async function request(body, form = false) {
  inserts = []; emails = [];
  const payload = { email: "visitor@example.com", state: "CT", origin: "hartford", ...body };
  const res = await onRequestPost({
    request: new Request("https://liquorpermitleads.com/api/sample-lead", {
      method: "POST",
      headers: { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" },
      body: form ? new URLSearchParams(payload).toString() : JSON.stringify(payload),
    }), env,
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.stored, true);
  assert.equal(result.emailed, true);
}
const sampleCities = () => {
  const part = emails[0].html.split("<h3>Redacted sample rows</h3>")[1].split("</table>")[0];
  return [...part.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => m[3]);
};

try {
  const cases = [
    ["https://www.google.com/", "google"], ["https://www.google.co.uk/", "google"],
    ["https://www.bing.com/", "bing"], ["https://chatgpt.com/", "ai-assistant"],
    ["https://www.perplexity.ai/", "ai-assistant"], ["https://claude.ai/", "ai-assistant"],
    ["https://gemini.google.com/", "ai-assistant"], ["https://copilot.microsoft.com/", "ai-assistant"],
    ["https://l.facebook.com/", "facebook"], ["https://m.facebook.com/", "facebook"],
    ["https://old.reddit.com/", "reddit"], ["https://example.org/", "other-referral"],
    ["https://google.com.example.org/", "other-referral"], [null, "direct"],
  ];
  for (const [ref, expected] of cases) assert.equal(classifyChannel(ref, null), expected, String(ref));
  assert.equal(classifyChannel(null, "facebook"), "facebook");
  assert.equal(classifyChannel(null, "chatgpt.com"), "ai-assistant");
  assert.equal(classifyChannel(null, "newsletter"), "other-referral");

  const now = new Date().toISOString();
  await request({
    referrer: "https://user:secret@www.google.com/search?q=private#x",
    landing_page: "/states/connecticut/hartford/?utm_source=x#form",
    utm_source: "test", utm_medium: "qa", utm_campaign: "campaign",
    utm_content: "<b>content</b>", utm_term: "term", pages_before: 3, first_seen_at: now,
    channel: "forged",
  });
  const stored = inserts[0];
  assert.equal(stored.referrer, "https://www.google.com/search");
  assert.equal(stored.landing_page, "/states/connecticut/hartford/");
  assert.equal(stored.utm_source, "test");
  assert.equal(stored.utm_medium, "qa");
  assert.equal(stored.utm_campaign, "campaign");
  assert.equal(stored.utm_term, "term");
  assert.equal(stored.pages_before, 3);
  assert.equal(stored.first_seen_at, now);
  assert.equal(stored.channel, "google");
  assert.equal(emails.length, 2);
  assert.deepEqual(emails[0].to, ["visitor@example.com"]);
  assert.equal(emails[0].bcc, undefined);
  assert.ok(!emails[0].html.includes("utm_source") && !emails[0].html.includes("Channel:"));
  assert.deepEqual(emails[1].to, ["internal@example.com"]);
  assert.ok(emails[1].html.includes("Channel: google"));
  assert.ok(emails[1].html.includes("utm_source=test"));
  assert.ok(emails[1].html.includes("&lt;b&gt;content&lt;/b&gt;"));

  let cities = sampleCities();
  assert.equal(cities.length, 5);
  assert.deepEqual(cities.slice(0, 3), ["Hartford", "Hartford", "Hartford"]);
  assert.ok(!cities.includes("Austin") && !cities.includes("Penacook"), cities.join(","));

  const row = (city, area = city) => ({ name: "Te•• " + city + area, permitType: "LIR", city, area, status: "Pending", date: "" });
  data = structuredClone(summary);
  data.states.CT.metros.hartford.samples = [row("Hartford"), row("H•")].slice(0, 1);
  const h2 = { ...row("Hartford"), name: "Tw••" };
  data.states.CT.metros.hartford.samples.push(h2, { ...row("Hartford"), name: "Th••" });
  data.states.CT.metros.stamford.samples = [];
  const outside = row("Boston", "Out of state / not listed");
  const unknown = { ...row("", ""), name: "Un••" };
  data.states.CT.samples = [outside, unknown, row("Waterbury"), row("Norwich")];
  await request({});
  assert.deepEqual(sampleCities(), ["Hartford", "Hartford", "Hartford", "Waterbury", "Norwich"]);
  data.states.CT.samples = [outside, unknown, row("Waterbury")];
  await request({});
  assert.deepEqual(sampleCities(), ["Hartford", "Hartford", "Hartford", "Waterbury", "Boston"]);

  data = structuredClone(summary);
  await request({ state: "ALL", origin: "" });
  const all = emails[0].html;
  assert.ok(all.includes("Coverage across <strong>" + STATES.length + "</strong> states"));
  assert.ok(!all.includes("across 8 states"));
  const issued = all.match(/<strong>Newly issued licenses:<\/strong> (.*?)<\/li>/)[1];
  for (const s of STATES.filter((x) => x.feedKind === "newly-issued")) assert.ok(issued.includes(s.name), s.name);
  const mixed = all.match(/Mixed feed: pending subset plus newly issued licenses, labeled by status:<\/strong> (.*?)<\/li>/)[1];
  for (const s of STATES.filter((x) => x.feedKind === "mixed")) assert.ok(mixed.includes(s.name), s.name);

  const invalid = readAttribution({
    referrer: "javascript:alert(1)", landing_page: "//evil.example/x", utm_source: "x".repeat(500),
    utm_medium: { bad: true }, pages_before: -2, first_seen_at: "yesterday",
  });
  assert.equal(invalid.referrer, null);
  assert.equal(invalid.landing_page, null);
  assert.equal(invalid.utm_source.length, 100);
  assert.equal(invalid.utm_medium, null);
  assert.equal(invalid.pages_before, null);
  assert.equal(invalid.first_seen_at, null);
  assert.equal(readAttribution({ first_seen_at: "2099-01-01T00:00:00Z" }).first_seen_at, null);

  await request({ landing_page: "/free-sample/", pages_before: "1", utm_source: "reddit" }, true);
  assert.equal(inserts[0].channel, "reddit");
  assert.equal(inserts[0].pages_before, 1);
  await request({});
  assert.equal(inserts[0].channel, null);

  console.error = () => {};
  failMigration = true;
  await request({ landing_page: "/" });
  assert.equal(inserts.length, 2);
  assert.equal("channel" in inserts[1], false);
  console.log("sample attribution and sample fix tests OK");
} finally {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  fs.rmSync(tmp, { recursive: true, force: true });
}
