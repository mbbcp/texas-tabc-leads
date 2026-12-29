#!/usr/bin/env node
// PRIVATE server-side delivery (GitHub Actions only).
// Emails every active subscriber the latest full CSV for their plan via Resend,
// and logs each delivery to Supabase. Skips cleanly if secrets are not configured.
//
// Two-plan model:
//   plan 'national' (or state_code 'ALL')  -> one CSV with all 18 live states
//   plan 'state'                          -> CSV for the subscriber's state_code
// Billing/library model:
//   annual (paid upfront)                 -> last year + next year (full queue)
//   monthly + one-time library purchase   -> full library in the first
//                                            (welcome) file, then last+current month
//   monthly                               -> last month + current month (~60d);
//                                            EVERY file seeded with the most
//                                            recent month if the window is
//                                            empty/implausibly small (undated
//                                            feeds) — rolling never-empty
// Legacy rows: 'statewide' -> Texas statewide; 'metro' -> Texas metro (legacy filter).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, DELIVERY_FROM_EMAIL
import { fetchPendingApplications, toPaidCsv, METROS } from "./lib/tabc.mjs";
import { buildSubscriberCsv, coverageLabel, isLiveState } from "./lib/subscriber-csv.mjs";
import { persistFirstSeenFromDisk } from "./persist-first-seen.mjs";
import { persistLeadLibraryFromDisk } from "./persist-lead-library.mjs";
import { dedupeSubscribers } from "./lib/delivery-dedupe.mjs";
import { cadenceFor, shouldSend } from "./lib/delivery-cadence.mjs";

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY } = process.env;
const FROM = process.env.DELIVERY_FROM_EMAIL || "Liquor Permit Leads <leads@example.com>";
const DRY = process.argv.includes("--dry-run");

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || (!RESEND_API_KEY && !DRY)) {
  console.log("Delivery skipped: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / RESEND_API_KEY not configured.");
  process.exit(0);
}

const sb = (path, init = {}) =>
  fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });

const LEGACY_METRO_LABELS = Object.fromEntries(METROS.map((m) => [m.slug, m.label]));

/** Decide what a subscriber receives. */
export function coverageFor(s) {
  const plan = String(s.plan || "").toLowerCase();
  const code = String(s.state_code || "").toUpperCase();
  if (plan === "national" || code === "ALL") return { kind: "multi", coverage: "ALL", plan: "national" };
  if (plan === "state") return { kind: "multi", coverage: isLiveState(code) ? code : "TX", plan: "state" };
  if (plan === "metro" && s.metro && s.metro !== "statewide") return { kind: "legacy-metro", coverage: s.metro, plan: "metro" };
  return { kind: "multi", coverage: "TX", plan: "statewide" };
}

async function readSubscribers() {
  let res = await sb("subscribers?status=eq.active&select=id,email,plan,metro,state_code,enriched,billing_interval,library_access,welcome_sent_at,delivery_cadence,created_at");
  if (!res.ok) res = await sb("subscribers?status=eq.active&select=id,email,plan,metro,state_code,enriched,welcome_sent_at");
  if (!res.ok) res = await sb("subscribers?status=eq.active&select=id,email,plan,metro,state_code,welcome_sent_at");
  if (!res.ok) {
    // Before the state_code migration, fall back to the legacy columns.
    res = await sb("subscribers?status=eq.active&select=id,email,plan,metro,welcome_sent_at");
  }
  if (!res.ok) throw new Error(`Supabase read failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

// Accumulate first-seen history in Supabase (this step has the env;
// the CI sync step does not yet). Non-fatal, runs even with 0 subs.
try { console.log("First-seen persist:", JSON.stringify(await persistFirstSeenFromDisk())); }
catch (e) { console.error("First-seen persist failed: " + e.message); }
// Accumulate historical library + enrichment cache (never delete).
try { console.log("Lead library persist:", JSON.stringify(await persistLeadLibraryFromDisk())); }
catch (e) { console.error("Lead library persist failed: " + e.message); }

const rawSubs = await readSubscribers();
const subs = dedupeSubscribers(rawSubs, coverageFor);
console.log(`Active subscribers: ${rawSubs.length} rows, ${subs.length} deliveries after dedupe (same email+coverage merged, enriched wins)`);
if (!subs.length) process.exit(0);

/** Full library for annual subscribers and for a library buyer's first
 *  (welcome) file; monthly subscribers otherwise get last + current month. */
export function fullLibraryFor(s) {
  if (String(s.billing_interval || "").toLowerCase() === "annual") return true;
  return !!s.library_access && !s.welcome_sent_at;
}

const cache = new Map();
async function csvFor(cov, enriched = false, fullLibrary = true) {
  const key = cov.kind + ":" + cov.coverage + (enriched ? ":enriched" : "") + (fullLibrary ? ":full" : ":30d-seed");
  if (!cache.has(key)) {
    if (cov.kind === "legacy-metro") {
      const rows = await fetchPendingApplications();
      cache.set(key, toPaidCsv(rows, { county: cov.coverage }));
    } else {
      cache.set(key, await buildSubscriberCsv(cov.coverage, { enriched, windowDays: fullLibrary ? null : 60, seedWindow: !fullLibrary }));
    }
  }
  return cache.get(key);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let sent = 0, failed = 0, skipped = 0;
const today = new Date().toISOString().slice(0, 10);

for (const s of subs) {
  const cov = coverageFor(s);
  const fullLibrary = fullLibraryFor(s);
  const label = cov.kind === "legacy-metro"
    ? (LEGACY_METRO_LABELS[cov.coverage] || cov.coverage) + ", Texas"
    : cov.coverage === "ALL" ? "all 18 live states (National)" : coverageLabel(cov.coverage);
  const fileTag = cov.kind === "legacy-metro" ? "tx-" + cov.coverage : cov.coverage === "ALL" ? "national" : cov.coverage.toLowerCase();
  let csv, count, cohorts;
  try {
    ({ csv, count, cohorts } = await csvFor(cov, !!s.enriched, fullLibrary));
  } catch (e) {
    failed++;
    console.error(`Skipping subscriber ${s.id}: ${e.message}`);
    if (!DRY) await sb("deliveries", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ subscriber_id: s.id, email: s.email, kind: "daily", metro: fileTag, status: "failed", error: String(e.message || e).slice(0, 500) }) });
    continue;
  }
  const welcome = !s.welcome_sent_at;
  const cadence = cadenceFor(s, cov);
  const decision = shouldSend({ cadence, cohorts, welcome });
  if (!decision.send) { skipped++; console.log(`Skip ${s.email} ${fileTag}: ${decision.reason} (cadence=${cadence})`); continue; }
  const enriched = !!s.enriched;
  const edition = enriched ? "Enriched" : "Standard";
  if (DRY) { console.log(`[dry-run] ${s.email} plan=${s.plan} cadence=${cadence} decision=${decision.reason} enriched=${enriched} -> ${fileTag} (${count} rows, newToday=${cohorts?.["New Today"] ?? "?"})`); continue; }
  let log = { subscriber_id: s.id, email: s.email, kind: welcome ? "welcome" : cadence, metro: fileTag, row_count: count };
  const windowNote = fullLibrary
    ? "Your annual plan includes the last year of records plus the next year of new filings — the full queue, refreshed every day."
    : "Your monthly plan covers last month plus the current month, refreshed every day — where filings aren't dated, each file covers the most recent two months, so it is never empty. Annual billing includes the last year plus the next year; the full library (last year) is also a one-time add-on.";
  const scope = cov.coverage === "ALL" && cov.kind === "multi"
    ? "pending liquor license applications (and newly issued licenses where states publish those instead) across all 18 live states"
    : "liquor license records for " + esc(label);
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM,
        to: [s.email],
        subject: welcome
          ? `Welcome to Liquor Permit Leads: your ${edition} ${label} liquor license leads`
          : cadence === "weekly" ? `Liquor Permit Leads weekly digest (${edition}): ${label} liquor license leads (${today})` : `Liquor Permit Leads daily update (${edition}): ${label} liquor license leads (${today})`,
        html: `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5"><p>${welcome ? "Thanks for subscribing to Liquor Permit Leads. " : ""}Attached is the latest <strong>${edition}</strong> list of ${scope}, cleaned into one consistent format and sorted newest first.${enriched ? " This is your Contact Enrichment file: it includes the Est. Project Budget band, Budget Basis, and Budget Confidence columns (estimated planning bands based on venue/permit type, not disclosed budgets — sort or filter on them to prioritize bigger projects), plus the Best Contact, role, phone, email, confidence, and evidence columns. You will not receive a separate standard file." : " This is the standard file (no contact-enrichment or budget-band columns)."}</p><p><strong>${count}</strong> venues are included${cohorts ? ` — <strong>${cohorts["New Today"]}</strong> new today, <strong>${cohorts["New This Week"]}</strong> new this week, <strong>${cohorts["New This Month"]}</strong> new this month. Filter the <strong>New Cohort</strong> column to see only what's new; rows are sorted newest first` : ""}. ${windowNote}</p><p>${cadence === "weekly" ? "You'll receive one refreshed " + edition + " file every Monday. Filter the New Cohort column for new names this week." : "You'll receive a refreshed " + edition + " file on days with new names — never a daily email with nothing new."} Change cadence anytime on your account page. To change coverage or cancel, just reply to this email.</p><p>— Liquor Permit Leads</p></div>`,
        attachments: [{ filename: `liquor-permit-leads-${fileTag}-${enriched ? "enriched" : "standard"}-${today}.csv`, content: Buffer.from(csv, "utf8").toString("base64") }],
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend HTTP ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
    log = { ...log, status: "sent", provider_id: body.id };
    if (welcome) for (const id of (s._mergedIds || [s.id])) await sb(`subscribers?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ welcome_sent_at: new Date().toISOString() }) });
    sent++;
  } catch (e) {
    log = { ...log, status: "failed", error: String(e.message || e).slice(0, 500) };
    failed++;
    console.error(`Delivery failed for subscriber ${s.id}: ${e.message}`);
  }
  await sb("deliveries", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(log) });
}
console.log(`Deliveries sent: ${sent}, skipped (cadence/no-new): ${skipped}, failed: ${failed}`);
if (failed && !sent) process.exit(1);
