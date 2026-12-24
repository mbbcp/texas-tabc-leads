// PRIVATE multi-state subscriber CSV builder (server-side delivery only).
// Reads the full normalized records written by scripts/sync-states.mjs into
// private/states/<ST>.json (git-ignored, never copied into dist/) and builds one
// consistent CSV for a Single State subscriber or the National (all live states) file.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./states-meta.mjs";
import { fetchPendingApplications } from "./tabc.mjs";
import { LOOKUP_COLUMNS, lookupUrls } from "./lookup-urls.mjs";
import { venueCategory, statusStage, eventType } from "./harmonize.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const priv = path.join(root, "private", "states");

export const LIVE_STATES = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH"];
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
    if (Array.isArray(d.rows) && d.rows.length) return d.rows.map((r) => ({ ...r, state: code }));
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
  ["phone", "Phone"],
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
 */
export async function buildSubscriberCsv(coverage) {
  const cov = String(coverage || "TX").toUpperCase();
  const codes = cov === "ALL" ? LIVE_STATES : [isLiveState(cov) ? cov : "TX"];
  const rows = [];
  const missing = [];
  for (const c of codes) {
    try { rows.push(...(await loadState(c))); } catch (e) { missing.push(c); console.error(String(e.message || e)); }
  }
  if (!rows.length) throw new Error("No records available for coverage " + cov);
  rows.sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || "")) ||
    String(a.state).localeCompare(String(b.state)) ||
    String(a.name || "").localeCompare(String(b.name || "")));
  const lines = [COLUMNS.map(([, h]) => cell(h)).join(",")];
  for (const r of rows) {
    const rec = {
      ...r,
      county: r.county || r.area || "",
      zip: r.zip ? String(r.zip) : "",
      permitName: permitName(r.state, r.permitType),
      feed: FEED_KIND[r.state] === "newly-issued" ? "Newly issued license" : r.state === "WA" ? "New application (last 30 days)" : "Pending application",
      date: r.date ? String(r.date).slice(0, 10) : "",
      venueCategory: venueCategory(permitName(r.state, r.permitType), r.permitType),
      statusStage: statusStage(r.status, FEED_KIND[r.state]),
      eventType: eventType(r.status, FEED_KIND[r.state]),
    };
    Object.assign(rec, lookupUrls(r.state, rec));
    lines.push(COLUMNS.map(([k]) => cell(rec[k])).join(","));
  }
  return { csv: lines.join("\r\n") + "\r\n", count: rows.length, coverage: cov, missing };
}
