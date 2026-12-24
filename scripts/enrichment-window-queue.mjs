#!/usr/bin/env node
// Pre-enrichment worklist: the exact deduped last+current-month window a
// monthly subscriber receives (60d, seeded 2mo for undated feeds), per state.
// Michael ruling 2026-12-24: enrich trailing window BEFORE sending, not
// real-time blank-fill. Writes private/enrichment-window/<ST>.json (uncached
// rows, venue-priority + newest first) and prints counts/cached/test-ready.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";
import { venueCategory, statusStage } from "./lib/harmonize.mjs";
import { dedupeLocations } from "./lib/dedupe.mjs";
import { LIVE_STATES, recordHash, firstSeenOf, selectWindowedRows, expectedMonthlyVolume } from "./lib/subscriber-csv.mjs";
import { loadEnrichmentCacheRemote } from "./lib/lead-library-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, "utf8")); } catch { return d; } };
const seen = await readJson(path.join(root, "data/seen-ids.json"), {});
const summary = await readJson(path.join(root, "site/data/states-summary.json"), {});
let cache = await readJson(path.join(root, "private/enrichment-cache.json"), {});
try { const r = await loadEnrichmentCacheRemote(); if (r) cache = { ...cache, ...r }; } catch {}
const DEC = Object.fromEntries(STATES.map(s => [s.code, new Map((s.decoder||[]).map(([c,n])=>[String(c).toLowerCase(),n]))]));
const FEED = Object.fromEntries(STATES.map(s => [s.code, s.feedKind]));
const PRIORITY = ["Hotel","Restaurant","Bar/on-premise","Grocery","Liquor/package store","Caterer/event venue","Event venue","Retail (off-premise)","Producer (brewery/winery/distillery)","Private club","Distributor/wholesale","Other/unclassified"];
const rank = c => { const i = PRIORITY.indexOf(c); return i < 0 ? PRIORITY.length : i; };

await mkdir(path.join(root, "private/enrichment-window"), { recursive: true });
const report = {};
for (const code of LIVE_STATES) {
  const data = await readJson(path.join(root, `private/states/${code}.json`), { rows: [] });
  const nameOf = r => DEC[code]?.get(String(r.permitType||"").toLowerCase()) || r.permitType || "";
  const rows = (data.rows||[]).map(r => ({ ...r, state: code }));
  for (const r of rows) r.firstSeen = firstSeenOf(seen, r);
  const { rows: deduped } = dedupeLocations(rows, { permitNameOf: nameOf,
    categoryOf: r => venueCategory(nameOf(r), r.permitType),
    stageOf: r => statusStage(r.status, FEED[code]) });
  const newLast30 = summary.states?.[code]?.newLast30 || 0;
  const sel = selectWindowedRows(deduped, { windowDays: 60, seedWindow: true,
    expectedMonthly: expectedMonthlyVolume(deduped.length, newLast30) });
  const win = sel.rows.filter(r => !/Tobacco|Shipper/.test(venueCategory(nameOf(r), r.permitType)));
  const isCached = r => [r.id, ...(r.mergedIds||[])].some(id => cache[recordHash(code, id || (r.name+"|"+r.address))]);
  const uncached = win.filter(r => !isCached(r)).map(r => ({
    record_hash: recordHash(code, r.id || (r.name+"|"+r.address)), state: code, id: r.id||"",
    name: r.name||"", dba: r.dba||"", address: r.address||"", city: r.city||"",
    county: r.county||r.area||"", zip: r.zip||"", phone: r.phone||"",
    permitType: r.permitType||"", permitName: nameOf(r), status: r.status||"",
    date: r.date||"", firstSeen: r.firstSeen||"", venueCategory: venueCategory(nameOf(r), r.permitType),
  })).sort((a,b) => rank(a.venueCategory)-rank(b.venueCategory) || String(b.date||b.firstSeen).localeCompare(String(a.date||a.firstSeen)));
  await writeFile(path.join(root, `private/enrichment-window/${code}.json`),
    JSON.stringify({ generatedAt: new Date().toISOString(), state: code, windowRows: win.length,
      cached: win.length - uncached.length, seeded: sel.seeded, queue: uncached }, null, 2) + "\n");
  report[code] = { total: deduped.length, window: win.length, cached: win.length-uncached.length,
    uncached: uncached.length, seeded: sel.seeded,
    pctAttempted: win.length ? Math.round(100*(win.length-uncached.length)/win.length) : 100 };
}
console.log(JSON.stringify(report, null, 2));
const tot = Object.values(report).reduce((a,s)=>({window:a.window+s.window,cached:a.cached+s.cached,uncached:a.uncached+s.uncached}),{window:0,cached:0,uncached:0});
console.log("TOTAL", JSON.stringify(tot));
console.log("TEST-READY (>=90% attempted):", Object.entries(report).filter(([,s])=>s.pctAttempted>=90).map(([c])=>c).join(", ") || "none yet");
