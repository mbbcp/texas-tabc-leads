#!/usr/bin/env node
// Multi-state daily sync for Liquor Permit Leads.
// 1. Runs scripts/fetch_states.py, which pulls live data for 18 states:
//    TX, NY, CA, VA, PA, CT, IN, WA, OH, NC (pending), CO, MO, FL, TN, NJ
//    (newly issued), AZ, IL/Chicago, MI (mixed) into
//    private/states/<ST>.json (git-ignored, full records).
// 2. Builds the REDACTED public summary site/data/states-summary.json: aggregate
//    counts, freshest dates, agency metadata, top areas, permit-type breakdowns and
//    5 masked sample rows per state and per metro. No street addresses, ZIPs,
//    phones, license IDs, or unmasked business names.
// 3. Per-state resilience: if a state fails to refresh, its last-known-good public
//    summary is kept and flagged "stale".
// 4. Also refreshes the legacy Texas data/public-summary.json used by existing pages.
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";
import { venueCategory, statusStage, eventType, OPEN_STAGES, isNonVenueRow, normalizeAddressFields } from "./lib/harmonize.mjs";
import { dedupeLocations } from "./lib/dedupe.mjs";
import { metroOpeningBlock } from "./lib/opening-soon.mjs";
import { createHash } from "node:crypto";
import { fetchPendingApplications, fetchSourceUpdatedAt, buildPublicSummary } from "./lib/tabc.mjs";
import { loadRemoteFirstSeen, mergeRemote, upsertFirstSeen, upsertDailyCounts, supabaseEnv } from "./lib/first-seen-store.mjs";
import { persistLeadLibraryFromDisk } from "./persist-lead-library.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const priv = path.join(root, "private", "states");
const outFile = path.join(root, "site", "data", "states-summary.json");
const args = process.argv.slice(2);
const now = new Date();

if (!args.includes("--no-fetch")) {
  const py = spawnSync("python3", [path.join(root, "scripts", "fetch_states.py")], { stdio: "inherit" });
  if (py.status !== 0) console.error("fetch_states.py exited with " + py.status + "; falling back to last-known-good data where needed");
}

const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));
const previous = existsSync(outFile) ? await readJson(outFile).catch(() => null) : null;
// First-seen tracking: hashed record IDs -> [firstSeenDate, source].
// source "date" = backfilled from filing date, "backfill" = present when
// tracking started (excluded from new-add counts), "observed" = first
// appeared in a daily snapshot after tracking started. Only reliable way
// to count new adds for states with no filing date (CA, CT, PA, VA).
// Committed by the daily workflow; hashes only, no PII.
const seenFile = path.join(root, "data", "seen-ids.json");
const seen = existsSync(seenFile) ? await readJson(seenFile).catch(() => ({})) : {};
// Durable store: seen-ids.json is not committed by CI, so merge the
// Supabase copy (lead_first_seen) when env is present and upsert
// changes back after the sync. File-only fallback for local dev.
const seenState = {};
const changedHashes = new Set();
const trackingStarted = Object.keys(seen).length > 0;
if (supabaseEnv()) {
  try {
    const remote = await loadRemoteFirstSeen();
    for (const h of mergeRemote(seen, seenState, remote)) changedHashes.add(h);
    console.log(`First-seen: loaded ${remote.length} rows from Supabase, merged map has ${Object.keys(seen).length}`);
  } catch (e) { console.error("First-seen Supabase load failed (file fallback): " + e.message); }
}
const todayStr = now.toISOString().slice(0, 10);
const seenKey = (code, id) => createHash("sha256").update(code + ":" + id).digest("hex").slice(0, 24);
function trackSeen(state, rows) {
  let new7 = 0, new30 = 0;
  const d7 = new Date(now - 7 * 864e5).toISOString().slice(0, 10);
  const d30 = new Date(now - 30 * 864e5).toISOString().slice(0, 10);
  for (const r of rows) {
    const k = seenKey(state.code, r.id || (r.name + "|" + r.address));
    if (!seenState[k]) { seenState[k] = state.code; }
    if (!seen[k]) {
      // Undated record appearing after tracking started = observed new.
      seen[k] = r.date ? [r.date, "date"] : [todayStr, trackingStarted ? "observed" : "backfill"];
      changedHashes.add(k);
    } else if (seen[k][1] === "backfill" && r.date) { seen[k] = [r.date, "date"]; changedHashes.add(k); }
    const [first, src] = seen[k];
    if (src !== "backfill") { if (first >= d30) new30++; if (first >= d7) new7++; }
    r.firstSeen = first; r.firstSeenSource = src;
  }
  return { new7, new30 };
}

function maskName(name) {
  const s = String(name || "").trim();
  if (!s) return "Not listed";
  return s
    .split(/\s+/)
    .map((w) => {
      const lead = w.match(/^[^A-Za-z0-9]*/)?.[0] || "";
      const core = w.slice(lead.length);
      if (!core) return w;
      if (/^\d/.test(core)) return lead + "•••";
      const keep = core.length <= 3 ? 1 : 2;
      return lead + core.slice(0, keep) + "•".repeat(Math.min(4, Math.max(2, core.length - keep)));
    })
    .join(" ");
}

function countBy(rows, fn) {
  const m = new Map();
  for (const r of rows) {
    const k = fn(r) || "Unknown";
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

function newestFirst(rows) {
  return [...rows].sort((a, b) => (b.date || "").localeCompare(a.date || "") || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
}

function samples(rows, n = 5, preferInState = false) {
  const sorted = newestFirst(rows);
  const good = sorted.filter((r) => r.city || (r.area && !/unknown|not listed|out of state|no premises/i.test(r.area)));
  let pool = good.length >= n ? good : sorted;
  if (preferInState) {
    const bad = /^(unknown.*|not listed|out[ -]of[ -]state.*|no premises.*|na|tbd|–|-)?$/i;
    const preferred = (r) => {
      const city = String(r.city || "").trim(), area = String(r.area || "").trim();
      if ([city, area].some((v) => /out[ -]of[ -]state|not listed/i.test(v))) return false;
      return city ? !bad.test(city) : !bad.test(area);
    };
    pool = [...sorted.filter(preferred), ...sorted.filter((r) => !preferred(r))];
  }
  const pick = [];
  const seen = new Set();
  for (const r of pool) {
    const k = (r.name || r.dba || "") + "|" + (r.city || "");
    if (seen.has(k)) continue;
    seen.add(k);
    pick.push(r);
    if (pick.length >= n) break;
  }
  return pick.map((r) => ({
    date: r.date || "",
    name: maskName(r.name || r.dba),
    permitType: r.permitType || "Unknown",
    city: r.city || "",
    area: r.area || "",
    status: r.status || "",
  }));
}

function summarize(state, payload) {
  const rows = payload.rows;
  const dates = rows.map((r) => r.date).filter(Boolean).sort();
  const areas = countBy(rows, (r) => r.area).map(([name, count]) => ({ name, count }));
  const types = countBy(rows, (r) => r.permitType).map(([type, count]) => ({ type, count }));
  const statuses = Object.fromEntries(countBy(rows, (r) => r.status));
  const decoder = new Map((state.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]));
  const permitName = (r) => decoder.get(String(r.permitType || "").toLowerCase()) || r.permitType || "";
  const venueCategories = Object.fromEntries(countBy(rows, (r) => venueCategory(permitName(r), r.permitType)));
  const statusStages = Object.fromEntries(countBy(rows, (r) => statusStage(r.status, state.feedKind)));
  const eventTypes = Object.fromEntries(countBy(rows, (r) => eventType(r.status, state.feedKind)));
  const queueOpen = rows.filter((r) => OPEN_STAGES.includes(statusStage(r.status, state.feedKind))).length;
  const metros = {};
  for (const m of state.metros) {
    const set = new Set(m.areas.map((a) => a.toLowerCase()));
    const list = rows.filter((r) => set.has(String(r.area || "").toLowerCase()));
    metros[m.slug] = {
      slug: m.slug,
      name: m.name,
      label: m.label,
      count: list.length,
      permitTypes: countBy(list, (r) => r.permitType).slice(0, 8).map(([type, count]) => ({ type, count })),
      samples: samples(list, 5),
      freshestDate: list.map((r) => r.date).filter(Boolean).sort().pop() || "",
      // Redacted data block for the "opening soon" metro template (build.mjs
      // decides which states use it via site/config.json openingSoonMetros).
      opening: metroOpeningBlock(state, list, now, {
        categoryOf: (r) => venueCategory(permitName(r), r.permitType),
        nameOf: permitName,
      }),
    };
  }
  return {
    code: state.code,
    slug: state.slug,
    name: state.name,
    feedKind: state.feedKind,
    count: rows.length,
    freshestDate: dates.pop() || "",
    fetchedAt: payload.fetchedAt,
    sourceMeta: payload.meta || {},
    areaCount: areas.filter((a) => !/unknown|not listed|out of state|no premises/i.test(a.name)).length,
    topAreas: areas.slice(0, 12),
    permitTypes: types.slice(0, 15),
    statuses,
    venueCategories,
    pendingCount: rows.filter((r) => OPEN_STAGES.includes(statusStage(r.status, state.feedKind))).length,
    issuedCount: rows.filter((r) => statusStage(r.status, state.feedKind) === "issued").length,
    statusStages,
    eventTypes,
    queueOpen,
    samples: samples(rows, 5, true),
    metros,
  };
}

const states = {};
const log = [];
for (const st of STATES) {
  const file = path.join(priv, st.code + ".json");
  const errFile = path.join(priv, st.code + ".error");
  const failed = existsSync(errFile);
  const prev = previous && previous.states ? previous.states[st.code] : null;
  let payload = null;
  if (existsSync(file)) {
    try { payload = await readJson(file); } catch { payload = null; }
  }
  if (payload && !failed) {
    trackSeen(st, payload.rows); // raw history/first-seen accumulation
    // Location dedupe upstream of summary: every published count, CPL,
    // schema and llms figure downstream is deduped venues, not applications.
    const decoder = new Map((st.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]));
    const nameOf = (r) => decoder.get(String(r.permitType || "").toLowerCase()) || r.permitType || "";
    const { rows: deduped, merged } = dedupeLocations(payload.rows.map((r) => normalizeAddressFields({ ...r, state: st.code })), {
      permitNameOf: nameOf,
      categoryOf: (r) => venueCategory(nameOf(r), r.permitType),
      stageOf: (r) => statusStage(r.status, st.feedKind),
    });
    if (merged) console.log(`Dedupe ${st.code}: ${payload.rows.length} applications -> ${deduped.length} locations (${merged} merged)`);
    // Published counts = opening venues only: standalone tobacco/shipper/
    // carrier permits excluded (matches delivered CSV; raw library keeps all).
    const venueRows = deduped.filter((r) => !isNonVenueRow(r, venueCategory(nameOf(r), r.permitType)));
    if (venueRows.length !== deduped.length) console.log(`Non-venue filter ${st.code}: ${deduped.length} -> ${venueRows.length} venues (${deduped.length - venueRows.length} excluded)`);
    deduped.length = 0; deduped.push(...venueRows);
    const d7 = new Date(now - 7 * 864e5).toISOString().slice(0, 10);
    const d30 = new Date(now - 30 * 864e5).toISOString().slice(0, 10);
    const adds = {
      new7: deduped.filter((r) => r.firstSeenSource !== "backfill" && r.firstSeen >= d7).length,
      new30: deduped.filter((r) => r.firstSeenSource !== "backfill" && r.firstSeen >= d30).length,
    };
    const s = summarize(st, { ...payload, rows: deduped });
    s.newLast7 = adds.new7; s.newLast30 = adds.new30;
    s.refreshStatus = "fresh";
    s.lastGoodAt = payload.fetchedAt;
    states[st.code] = s;
    log.push({ state: st.code, status: "fresh", count: s.count });
  } else if (prev) {
    states[st.code] = { ...prev, feedKind: st.feedKind, refreshStatus: "stale" };
    let err = "no private data";
    if (failed) err = (await readFile(errFile, "utf8")).slice(0, 200);
    log.push({ state: st.code, status: "stale (kept last-known-good)", count: prev.count, error: err });
  } else if (payload) {
    const s = summarize(st, payload);
    s.refreshStatus = "stale";
    s.lastGoodAt = payload.fetchedAt;
    states[st.code] = s;
    log.push({ state: st.code, status: "stale (from previous private snapshot)", count: s.count });
  } else {
    log.push({ state: st.code, status: "missing", count: 0 });
  }
}

const have = Object.values(states);
const pending = have.filter((s) => s.feedKind === "pending" || s.feedKind === "mixed");
const issued = have.filter((s) => s.feedKind === "newly-issued" || s.feedKind === "mixed");
const summary = {
  brand: "Liquor Permit Leads",
  generatedAt: now.toISOString(),
  national: {
    statesCovered: have.length,
    pendingStates: pending.length,
    newlyIssuedStates: issued.length,
    pendingTotal: have.reduce((a, s) => a + (s.pendingCount ?? (s.feedKind === "pending" ? s.count : 0)), 0),
    newlyIssuedTotal: have.reduce((a, s) => a + (s.issuedCount ?? (s.feedKind === "newly-issued" ? s.count : 0)), 0),
    allTotal: have.reduce((a, s) => a + s.count, 0),
    queueOpen: have.reduce((a, s) => a + (s.queueOpen || 0), 0),
    newLast7: have.reduce((a, s) => a + (s.newLast7 || 0), 0),
    newLast30: have.reduce((a, s) => a + (s.newLast30 || 0), 0),
    trackingNote: "newLast7/newLast30 count records first seen in that window (filing date where published, else first daily snapshot containing the record). Backfilled undated records are excluded until observed turnover accumulates.",
  },
  refreshLog: log.map((l) => l.error ? { ...l, error: String(l.error).replace(/https?:\/\/\S+/g, "[url]") } : l),
  states,
};

const json = JSON.stringify(summary, null, 2);
const FORBIDDEN = ['"address"', '"zip"', '"phone"', '"owner"', '"application_id"', '"id"', '"dba"', '"licensee"', '"legalname"'];
for (const f of FORBIDDEN) if (json.includes(f)) throw new Error("Public states summary contains protected field " + f);
await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, json + "\n");
await writeFile(seenFile, JSON.stringify(seen) + "\n");
if (supabaseEnv()) {
  try {
    const n = await upsertFirstSeen(process.env, seen, seenState, [...changedHashes]);
    const counts = have.filter((x) => x.refreshStatus === "fresh").map((x) => ({
      date: todayStr, state: x.code, pending: x.pendingCount || 0,
      issued: x.issuedCount || 0, new_last30: x.newLast30 || 0, total: x.count || 0,
    }));
    const c = await upsertDailyCounts(process.env, counts);
    console.log(`First-seen: upserted ${n} hashes, ${c} daily-count rows to Supabase`);
  } catch (e) { console.error("First-seen Supabase upsert failed: " + e.message); }
  try { console.log("Lead library persist:", JSON.stringify(await persistLeadLibraryFromDisk())); }
  catch (e) { console.error("Lead library persist failed: " + e.message); }
}

console.log("\nMulti-state sync summary:");
for (const l of log) console.log("  " + l.state + ": " + l.status + " - " + l.count + (l.error ? " - " + l.error : ""));
console.log("  Pending total (" + summary.national.pendingStates + " states): " + summary.national.pendingTotal + "; newly issued (" + summary.national.newlyIssuedStates + " states): " + summary.national.newlyIssuedTotal);
if (!have.length) { console.error("No state data available at all."); process.exit(1); }

// Silent accumulation: archive today's private snapshots so lead history
// is preserved for a future library/portal product (see docs/pricing-library.md).
try {
  const arch = spawnSync("node", [path.join(root, "scripts", "archive-snapshot.mjs")], { stdio: "inherit" });
  if (arch.status !== 0) console.error("archive-snapshot exited with " + arch.status);
} catch (e) {
  console.error("archive-snapshot failed: " + e.message);
}

try {
  const [rows, updatedAt] = await Promise.all([fetchPendingApplications(), fetchSourceUpdatedAt()]);
  const tx = buildPublicSummary(rows, updatedAt);
  tx.brand = "Liquor Permit Leads";
  const t = JSON.stringify(tx, null, 2);
  for (const f of ['"owner"', '"address"', '"zip"', '"phone"', '"application_id"']) if (t.includes(f)) throw new Error("legacy summary contains " + f);
  await mkdir(path.join(root, "data"), { recursive: true });
  await writeFile(path.join(root, "data", "public-summary.json"), t + "\n");
  console.log("  Legacy Texas summary refreshed: " + tx.statewide.total + " pending");
} catch (e) {
  console.error("  Legacy Texas summary not refreshed (kept previous): " + e.message);
}
