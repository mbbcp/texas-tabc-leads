// PRIVATE multi-state subscriber CSV builder (server-side delivery only).
// Reads the full normalized records written by scripts/sync-states.mjs into
// private/states/<ST>.json (git-ignored, never copied into dist/) and builds one
// consistent CSV for a Single State subscriber or the National (all live states) file.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./states-meta.mjs";
import { fetchPendingApplications } from "./tabc.mjs";
import { LOOKUP_COLUMNS, lookupUrls } from "./lookup-urls.mjs";
import { venueCategory, statusStage, eventType, isNonVenueRow, normalizeAddressFields } from "./harmonize.mjs";
import { dedupeLocations } from "./dedupe.mjs";
import { BUDGET_COLUMNS, budgetEstimate } from "./budget.mjs";
import { loadEnrichmentCacheRemote } from "./lead-library-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const priv = path.join(root, "private", "states");

export const LIVE_STATES = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH", "NC", "AZ", "IL", "MI", "TN", "NJ"];
export const STATE_NAMES = Object.fromEntries(STATES.map((s) => [s.code, s.name]));
const DECODERS = Object.fromEntries(STATES.map((s) => [s.code, new Map((s.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]))]));
const FEED_KIND = Object.fromEntries(STATES.map((s) => [s.code, s.feedKind]));

export function isLiveState(code) {
  return LIVE_STATES.includes(String(code || "").toUpperCase());
}

export function coverageLabel(code) {
  const c = String(code || "").toUpperCase();
  if (c === "ALL") return "all " + LIVE_STATES.length + " live states";
  return STATE_NAMES[c] ? STATE_NAMES[c] + " (" + c + ")" : c;
}

async function loadState(code) {
  const f = path.join(priv, code + ".json");
  if (existsSync(f)) {
    const d = JSON.parse(await readFile(f, "utf8"));
    if (Array.isArray(d.rows) && d.rows.length) return d.rows.map((r) => normalizeAddressFields({ ...r, state: code }));
  }
  // Last resort for Texas only: pull the live TABC feed and normalize it.
  if (code === "TX") {
    const rows = await fetchPendingApplications();
    return rows.map((r) => ({
      id: r.application_id, name: r.owner || r.trade_name || "", dba: r.trade_name && r.owner ? r.trade_name : "",
      address: [r.address, r.address_2].filter(Boolean).join(", "), city: r.city || "", county: r.county || "",
      area: r.county || "", permitType: r.license_type || "", status: r.applicationstatus || "",
      date: String(r.submission_date || r.application_submission_date || "").slice(0, 10), phone: "", zip: r.zip || "", state: "TX",
    }));
  }
  throw new Error("No private data available for " + code + " (run node scripts/sync-states.mjs first)");
}

const cell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

// Contact Enrichment add-on columns (enriched subscribers only), populated
// from private/enrichment-cache.json keyed by record hash (see docs/enrichment.md).
export const ENRICHMENT_COLUMNS = [
  ["bestContact", "Best Contact"],
  ["contactRole", "Contact Role"],
  ["contactPhone", "Contact Phone"],
  ["contactEmail", "Contact Email"],
  ["contactConfidence", "Contact Confidence"],
  ["contactEvidence", "Contact Evidence"],
];
export const recordHash = (state, id) =>
  createHash("sha256").update(state + ":" + id).digest("hex").slice(0, 24);

// First-seen tracking (data/seen-ids.json, hashed IDs -> [firstSeenDate, source]).
// Monthly subscribers get last month + current month (~60 days) by first-seen;
// annual/library subscribers get the full active library. Records whose
// first-seen source is "backfill" (present when tracking started, no filing
// date) count as library, not current-month, unless their record date is recent.
async function loadSeenIds() {
  const f = path.join(root, "data", "seen-ids.json");
  if (!existsSync(f)) return {};
  try { return JSON.parse(await readFile(f, "utf8")) || {}; } catch { return {}; }
}

export function firstSeenOf(seen, r) {
  const hit = seen[recordHash(r.state, r.id || (r.name + "|" + r.address))];
  if (hit && hit[1] !== "backfill" && hit[0]) return String(hit[0]).slice(0, 10);
  return r.date ? String(r.date).slice(0, 10) : "";
}

async function loadEnrichmentCache() {
  const f = path.join(root, "private", "enrichment-cache.json");
  let local = {};
  if (existsSync(f)) { try { local = JSON.parse(await readFile(f, "utf8")) || {}; } catch { local = {}; } }
  // Durable Supabase cache merges over local (accumulates permanently).
  try { const remote = await loadEnrichmentCacheRemote(); if (remote) return { ...local, ...remote }; } catch { /* local fallback */ }
  return local;
}

function enrichmentFields(cache, r) {
  // Enrichment may have been researched under a merged secondary record.
  const ids = [r.id, ...(r.mergedIds || [])];
  const hit = ids.map((id) => cache[recordHash(r.state, id || (r.name + "|" + r.address))]).find(Boolean);
  if (!hit) return {};
  const c = Array.isArray(hit.contacts) ? hit.contacts[0] || {} : hit;
  const email = c.email || c.contactEmail || hit.contactEmail || hit.email || "";
  let evidence = c.evidence || (Array.isArray(hit.sources) ? hit.sources.join(" ") : hit.contactEvidence || "");
  const verified = c.email_verified ?? c.emailVerified ?? hit.email_verified ?? hit.emailVerified;
  if (email && verified === true && !/email verified/i.test(evidence))
    evidence = [evidence, "Email verified deliverable."].filter(Boolean).join(" ");
  else if (email && verified === false && !/email (not )?verified/i.test(evidence))
    evidence = [evidence, "Email not verified."].filter(Boolean).join(" ");
  return {
    bestContact: c.name || hit.bestContact || "",
    contactRole: c.role || hit.contactRole || "",
    contactPhone: c.phone || c.contactPhone || hit.contactPhone || hit.phone || "",
    contactEmail: email,
    contactConfidence: c.confidence || hit.confidence || "",
    contactEvidence: evidence,
  };
}


// Rolling never-empty monthly file (Michael, 2026-12-24): no monthly file
// may be empty/implausibly thin — first file or any later file. Undated
// feeds (CA/VA/PA/CT/MI publish no filing dates, so backfill counts as
// library) can make the 60-day window ~0 even though the queue is
// large. When a monthly file's window is empty or implausibly small vs a
// typical month, seed it with the most recent records up to a typical
// two months' volume (last + current month). Seeded rows keep their real
// status/date columns; nothing is relabeled as new. Healthy windows are
// never seeded.
export function expectedMonthlyVolume(totalCount, newLast30) {
  // Monthly = last month + current month: seed target is two months.
  if (newLast30 > 0) return Math.round(newLast30 * 2);
  // No dated turnover observed yet: a queue turning over roughly yearly.
  return Math.min(2000, Math.max(100, Math.round(totalCount / 6)));
}

const recencyKey = (r) => String(r.date || "").slice(0, 10) || String(r.firstSeen || "").slice(0, 10);
const numericId = (r) => { const n = Number(String(r.id || "").replace(/\D/g, "")); return Number.isFinite(n) ? n : 0; };

/**
 * Pure windowing selection (unit-tested in scripts/test-never-empty.mjs).
 * rows must carry firstSeen. Returns { rows, seeded, expectedMonthly, windowCount }.
 */
export function selectWindowedRows(rows, { windowDays = 30, seedWindow = false, seedFirstFile = null, expectedMonthly = null, now = Date.now() } = {}) {
  const seed = seedFirstFile == null ? seedWindow : seedFirstFile; // seedFirstFile kept as legacy alias
  if (windowDays == null) return { rows, seeded: false, expectedMonthly: null, windowCount: rows.length };
  const cutoff = new Date(now - windowDays * 864e5).toISOString().slice(0, 10);
  const windowed = rows.filter((r) => r.firstSeen && r.firstSeen >= cutoff);
  const expected = expectedMonthly > 0 ? Math.round(expectedMonthly) : expectedMonthlyVolume(rows.length, 0);
  const implausiblySmall = windowed.length === 0 || windowed.length < expected * 0.1 || (windowed.length < 25 && windowed.length < expected * 0.5);
  if (!seed || !implausiblySmall || !rows.length)
    return { rows: windowed, seeded: false, expectedMonthly: expected, windowCount: windowed.length };
  const target = Math.min(rows.length, Math.max(50, expected));
  const seeded = [...rows]
    .sort((a, b) => recencyKey(b).localeCompare(recencyKey(a)) || numericId(b) - numericId(a) || String(a.name || "").localeCompare(String(b.name || "")))
    .slice(0, target);
  return { rows: seeded, seeded: true, expectedMonthly: expected, windowCount: windowed.length };
}

async function loadExpectedMonthly(coverage) {
  for (const f of [path.join(root, "site", "data", "states-summary.json"), path.join(root, "data", "public-summary.json")]) {
    if (!existsSync(f)) continue;
    try {
      const d = JSON.parse(await readFile(f, "utf8"));
      const n = coverage === "ALL" ? d.national?.newLast30 : d.states?.[coverage]?.newLast30;
      if (n > 0) return n;
    } catch { /* fall through to total/12 estimate */ }
  }
  return 0;
}

// Cohort tagging (Michael, 2026-12-28): daily file repeats the rolling
// window, so tag each row by first-seen age and sort newest cohort first.
// Pure date math on cached first-seen — no re-research, no token cost.
export const COHORTS = ["New Today", "New This Week", "New This Month", "Earlier in Window"];
export function cohortOf(firstSeen, now = Date.now()) {
  const d = String(firstSeen || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return "Earlier in Window";
  const age = Math.floor((Date.parse(new Date(now).toISOString().slice(0, 10)) - Date.parse(d)) / 864e5);
  if (age <= 0) return "New Today";
  if (age <= 7) return "New This Week";
  if (age <= 30) return "New This Month";
  return "Earlier in Window";
}

const COLUMNS = [
  ["state", "State"],
  ["id", "Record ID"],
  ["name", "Business / Legal Name"],
  ["dba", "DBA / Trade Name"],
  ["address", "Street Address"],
  ["city", "City"],
  ["county", "County / Area"],
  ["zip", "ZIP"],
  ["permitType", "Permit Type Code"],
  ["permitName", "Permit Type"],
  ["status", "Status"],
  ["feed", "Feed Type"],
  ["venueCategory", "Venue Category"],
  ["statusStage", "Status Stage"],
  ["eventType", "Event Type"],
  ["date", "Date"],
  ["firstSeen", "First Seen"],
  ["newCohort", "New Cohort"],
  ["phone", "Phone"],
  ["alsoPermits", "Also Filed / Secondary Permits"],
  ...LOOKUP_COLUMNS,
];

function permitName(code, type) {
  const t = String(type || "").trim();
  if (!t) return "";
  const hit = DECODERS[code]?.get(t.toLowerCase());
  return hit || t;
}

/**
 * Build the subscriber CSV.
 * @param {string} coverage state code (e.g. "CA") or "ALL" for National.
 * @param {object} opts enriched: add contact columns. windowDays: when set
 *   (monthly plan without library), keep only records first seen within the
 *   trailing window; omit/null for the full library (annual / library buyers).
 *   seedWindow: on every monthly file, seed an empty or implausibly small
 *   window with the last two months' worth of records (rolling
 *   never-empty). expectedMonthly overrides the volume estimate.
 */
export async function buildSubscriberCsv(coverage, opts = {}) {
  const enriched = !!opts.enriched;
  const windowDays = opts.windowDays == null ? null : Number(opts.windowDays);
  const cache = enriched ? await loadEnrichmentCache() : {};
  const seen = await loadSeenIds();
  const cov = String(coverage || "TX").toUpperCase();
  const codes = cov === "ALL" ? LIVE_STATES : [isLiveState(cov) ? cov : "TX"];
  const rows = [];
  const missing = [];
  for (const c of codes) {
    try { rows.push(...(await loadState(c))); } catch (e) { missing.push(c); console.error(String(e.message || e)); }
  }
  if (!rows.length) throw new Error("No records available for coverage " + cov);
  for (const r of rows) r.firstSeen = firstSeenOf(seen, r);
  // Location dedupe: one row per location/budget (secondary permits merged).
  const dedupedRows = [];
  for (const c of codes) {
    const stateRows = rows.filter((r) => r.state === c);
    const { rows: d, merged } = dedupeLocations(stateRows, {
      permitNameOf: (r) => permitName(r.state, r.permitType),
      categoryOf: (r) => venueCategory(permitName(r.state, r.permitType), r.permitType),
      stageOf: (r) => statusStage(r.status, FEED_KIND[r.state]),
    });
    if (merged) console.log(`Dedupe ${c}: ${stateRows.length} applications -> ${d.length} locations (${merged} secondary/duplicate merged)`);
    // Standalone non-venue permits (tobacco/shipper/carrier) are not
    // opening venues: exclude from delivery (raw library keeps them).
    const venues = d.filter((r) => !isNonVenueRow(r, venueCategory(permitName(r.state, r.permitType), r.permitType)));
    if (venues.length !== d.length) console.log(`Non-venue filter ${c}: ${d.length} -> ${venues.length} venues (${d.length - venues.length} tobacco/shipper/brand-registration excluded)`);
    dedupedRows.push(...venues);
  }
  rows.length = 0; rows.push(...dedupedRows);
  const totalCount = rows.length;
  const seedWindow = opts.seedWindow ?? opts.seedFirstFile ?? false;
  const expectedMonthly = windowDays != null && seedWindow
    ? (opts.expectedMonthly > 0 ? opts.expectedMonthly : expectedMonthlyVolume(totalCount, await loadExpectedMonthly(cov)))
    : null;
  const sel = selectWindowedRows(rows, { windowDays, seedWindow: !!seedWindow, expectedMonthly });
  let windowed = sel.rows;
  if (sel.seeded) console.log(`Never-empty seed: ${cov} monthly file window=${sel.windowCount}, seeded ${windowed.length} most-recent records (expected ~${sel.expectedMonthly}/mo).`);
  for (const r of windowed) r.newCohort = cohortOf(r.firstSeen);
  const cohorts = Object.fromEntries(COHORTS.map((c) => [c, windowed.filter((r) => r.newCohort === c).length]));
  windowed.sort((a, b) =>
    COHORTS.indexOf(a.newCohort) - COHORTS.indexOf(b.newCohort) ||
    String(b.firstSeen || "").localeCompare(String(a.firstSeen || "")) ||
    String(b.date || "").localeCompare(String(a.date || "")) ||
    String(a.state).localeCompare(String(b.state)) ||
    String(a.name || "").localeCompare(String(b.name || "")));
  // Budget band columns ride with Contact Enrichment (Michael, 2026-12-28):
  // enriched delivery + free samples carry them; the standard file does not.
  const columns = enriched ? [...COLUMNS, ...BUDGET_COLUMNS, ...ENRICHMENT_COLUMNS] : COLUMNS;
  const lines = [columns.map(([, h]) => cell(h)).join(",")];
  for (const r of windowed) {
    const rec = {
      ...r,
      county: r.county || r.area || "",
      zip: r.zip ? String(r.zip) : "",
      permitName: permitName(r.state, r.permitType),
      feed: FEED_KIND[r.state] === "newly-issued" ? "Newly issued license"
        : FEED_KIND[r.state] === "mixed" ? (/pending/i.test(r.status || "") ? "Pending application" : "Newly issued license")
        : r.state === "WA" ? "New application (last 30 days)" : "Pending application",
      date: r.date ? String(r.date).slice(0, 10) : "",
      venueCategory: venueCategory(permitName(r.state, r.permitType), r.permitType),
      statusStage: statusStage(r.status, FEED_KIND[r.state]),
      eventType: eventType(r.status, FEED_KIND[r.state]),
    };
    Object.assign(rec, lookupUrls(r.state, rec));
    if (enriched) {
      Object.assign(rec, budgetEstimate({
        category: rec.venueCategory, event: rec.eventType,
        permitText: rec.permitName + " " + (r.permitType || ""), statusText: r.status || "",
      }));
      Object.assign(rec, enrichmentFields(cache, r));
    }
    lines.push(columns.map(([k]) => cell(rec[k])).join(","));
  }
  return { csv: lines.join("\r\n") + "\r\n", count: windowed.length, totalCount, windowDays, coverage: cov, missing, seeded: sel.seeded, expectedMonthly: sel.expectedMonthly, windowCount: sel.windowCount, cohorts };
}
