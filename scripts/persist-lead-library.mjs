#!/usr/bin/env node
// Accumulate the historical library in Supabase from disk state:
// private/states/*.json -> lead_records (never delete), and
// private/enrichment-cache.json <-> enrichment_cache (merge both ways,
// remote wins on conflict as the durable copy). Called by
// deliver-subscribers (CI step with Supabase env) and sync-states when
// env present. Non-fatal; no-ops without env.
import { readFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toLeadRecord, upsertLeadRecords, loadEnrichmentCacheRemote, upsertEnrichmentCache, supabaseEnv } from "./lib/lead-library-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (f, d) => { try { return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : d; } catch { return d; } };

export async function persistLeadLibraryFromDisk(env = process.env) {
  if (!supabaseEnv(env)) return { skipped: true };
  const seen = await readJson(path.join(root, "data", "seen-ids.json"), {});
  const records = [];
  const priv = path.join(root, "private", "states");
  if (existsSync(priv)) {
    for (const f of readdirSync(priv).filter((x) => /^[A-Z]{2}\.json$/.test(x))) {
      const code = f.slice(0, 2);
      const payload = await readJson(path.join(priv, f), null);
      for (const r of payload?.rows || []) records.push(toLeadRecord(code, r, seen));
    }
  }
  const leads = await upsertLeadRecords(env, records);
  // Enrichment: push local entries not yet remote; remote is durable.
  const local = await readJson(path.join(root, "private", "enrichment-cache.json"), {});
  const remote = (await loadEnrichmentCacheRemote(env)) || {};
  const missing = Object.fromEntries(Object.entries(local).filter(([h]) => !remote[h]));
  const enriched = await upsertEnrichmentCache(env, missing);
  return { leads, enrichedPushed: enriched, enrichedRemote: Object.keys(remote).length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  persistLeadLibraryFromDisk()
    .then((r) => console.log("persist-lead-library:", JSON.stringify(r)))
    .catch((e) => { console.error("persist-lead-library failed: " + e.message); process.exit(1); });
}
