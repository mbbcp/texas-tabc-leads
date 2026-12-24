#!/usr/bin/env node
// PRIVATE enrichment worklist builder (bot input, never published).
// Reads private/states/<ST>.json + data/seen-ids.json and writes
// private/enrichment-queue.json: records first seen in the last N days that
// are not yet in private/enrichment-cache.json, prioritized by venue category.
// A scheduled Muse bot consumes the queue and writes results back to the
// cache (see docs/enrichment.md). Each contact needs: name, role, phone
// and/or email, confidence, evidence, and email_verified (bulk-verifier
// result for the email, true/false) — no opener/channel fields.
//
// Usage: node scripts/enrichment-queue.mjs [--days 2] [--cap 200]
//        ENRICHMENT_QUEUE_DAYS / ENRICHMENT_QUEUE_CAP env equivalents.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";
import { venueCategory } from "./lib/harmonize.mjs";
import { dedupeLocations } from "./lib/dedupe.mjs";
import { LIVE_STATES, recordHash } from "./lib/subscriber-csv.mjs";
import { loadEnrichmentCacheRemote, upsertEnrichmentCache } from "./lib/lead-library-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : dflt;
};
const DAYS = arg("days", Number(process.env.ENRICHMENT_QUEUE_DAYS) || 2);
const CAP = arg("cap", Number(process.env.ENRICHMENT_QUEUE_CAP) || 200);

const readJson = async (f, dflt) => {
  if (!existsSync(f)) return dflt;
  try { return JSON.parse(await readFile(f, "utf8")); } catch { return dflt; }
};
const seen = await readJson(path.join(root, "data", "seen-ids.json"), {});
const localCache = await readJson(path.join(root, "private", "enrichment-cache.json"), {});
let cache = localCache;
try {
  const remote = await loadEnrichmentCacheRemote();
  if (remote) {
    const missing = Object.fromEntries(Object.entries(localCache).filter(([h]) => !remote[h]));
    if (Object.keys(missing).length) await upsertEnrichmentCache(process.env, missing);
    cache = { ...localCache, ...remote };
  }
} catch (e) { console.error("Enrichment cache remote merge failed: " + e.message); }
const DECODERS = Object.fromEntries(STATES.map((s) => [s.code, new Map((s.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]))]));

// Buyer-value order: venues with build-out budgets and vendor decisions first.
const PRIORITY = ["Hotel", "Restaurant", "Bar/on-premise", "Grocery", "Liquor/package store",
  "Caterer/event venue", "Event venue", "Retail (off-premise)", "Producer (brewery/winery/distillery)",
  "Private club", "Distributor/wholesale", "Other/unclassified"];
const rank = (cat) => { const i = PRIORITY.indexOf(cat); return i < 0 ? PRIORITY.length : i; };

const cutoff = new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
const queue = [];
for (const code of LIVE_STATES) {
  const data = await readJson(path.join(root, "private", "states", code + ".json"), null);
  const nameOf = (r) => DECODERS[code]?.get(String(r.permitType || "").toLowerCase()) || r.permitType || "";
  const { rows: deduped } = dedupeLocations((data?.rows || []).map((r) => ({ ...r, state: code })), {
    permitNameOf: nameOf, categoryOf: (r) => venueCategory(nameOf(r), r.permitType),
  });
  for (const r of deduped) {
    const hash = recordHash(code, r.id || (r.name + "|" + r.address));
    const first = seen[hash];
    // Only genuinely new records: observed in a recent snapshot, or a recent
    // filing date. "backfill" rows predate tracking and are not new leads.
    if (!first || first[0] < cutoff || first[1] === "backfill") continue;
    if (cache[hash] || (r.mergedIds || []).some((id) => cache[recordHash(code, id)])) continue;
    const permitName = DECODERS[code]?.get(String(r.permitType || "").toLowerCase()) || r.permitType || "";
    const category = venueCategory(permitName, r.permitType);
    if (/Tobacco|Shipper/.test(category)) continue; // non-venue rows nobody sells to
    queue.push({
      record_hash: hash, state: code, id: r.id || "", name: r.name || "", dba: r.dba || "",
      address: r.address || "", city: r.city || "", county: r.county || r.area || "", zip: r.zip || "",
      permitType: r.permitType || "", permitName, status: r.status || "", date: r.date || "",
      firstSeen: first[0], venueCategory: category,
    });
  }
}
queue.sort((a, b) => rank(a.venueCategory) - rank(b.venueCategory)
  || String(b.firstSeen).localeCompare(String(a.firstSeen))
  || String(a.state).localeCompare(String(b.state)));
const capped = queue.slice(0, CAP);
await mkdir(path.join(root, "private"), { recursive: true });
const out = path.join(root, "private", "enrichment-queue.json");
await writeFile(out, JSON.stringify({ generatedAt: new Date().toISOString(), days: DAYS, cap: CAP, total: queue.length,
  contactFields: ["name", "role", "phone", "email", "confidence", "evidence", "email_verified"], queue: capped }, null, 2) + "\n");
console.log(`Enrichment queue: ${capped.length} of ${queue.length} new uncached records (last ${DAYS}d, cap ${CAP}) -> private/enrichment-queue.json`);
