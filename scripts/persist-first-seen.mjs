#!/usr/bin/env node
// Persist first-seen history + daily counts to Supabase from disk state
// (data/seen-ids.json + private/states/*.json + states-summary.json).
// Why this exists: the CI sync step has no Supabase env (workflow file
// cannot be pushed via the GitHub integration), but the deliver step
// does — so deliver-subscribers calls this first, guaranteeing history
// accumulates daily even before the workflow gains env on the sync
// step. Once it does, sync-states.mjs loads/merges/upserts directly
// and this becomes a harmless no-op re-upsert.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Non-fatal on failure.
import { readFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { loadRemoteFirstSeen, mergeRemote, upsertFirstSeen, upsertDailyCounts, supabaseEnv } from "./lib/first-seen-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seenKey = (code, id) => createHash("sha256").update(code + ":" + id).digest("hex").slice(0, 24);

export async function persistFirstSeenFromDisk(env = process.env) {
  if (!supabaseEnv(env)) return { skipped: true };
  const seenFile = path.join(root, "data", "seen-ids.json");
  const seen = existsSync(seenFile) ? JSON.parse(await readFile(seenFile, "utf8")) : {};
  const seenState = {};
  const priv = path.join(root, "private", "states");
  if (existsSync(priv)) {
    for (const f of readdirSync(priv).filter((x) => x.endsWith(".json"))) {
      const code = f.replace(".json", "");
      try {
        const payload = JSON.parse(await readFile(path.join(priv, f), "utf8"));
        for (const r of payload.rows || []) seenState[seenKey(code, r.id || (r.name + "|" + r.address))] = code;
      } catch { /* skip unreadable state file */ }
    }
  }
  const remote = await loadRemoteFirstSeen(env);
  const remoteHashes = new Set(remote.map((r) => r.record_hash));
  mergeRemote(seen, seenState, remote);
  // Upsert everything not yet remote, plus rows missing state remotely.
  const remoteNoState = new Set(remote.filter((r) => !r.state).map((r) => r.record_hash));
  const toUpsert = Object.keys(seen).filter((h) => !remoteHashes.has(h) || (remoteNoState.has(h) && seenState[h]));
  const n = await upsertFirstSeen(env, seen, seenState, toUpsert);

  let c = 0;
  const summaryFile = path.join(root, "site", "data", "states-summary.json");
  if (existsSync(summaryFile)) {
    const summary = JSON.parse(await readFile(summaryFile, "utf8"));
    const today = new Date().toISOString().slice(0, 10);
    const counts = Object.values(summary.states || {})
      .filter((x) => x.refreshStatus === "fresh")
      .map((x) => ({
        date: today, state: x.code, pending: x.pendingCount || 0,
        issued: x.issuedCount || 0, new_last30: x.newLast30 || 0, total: x.count || 0,
      }));
    c = await upsertDailyCounts(env, counts);
  }
  return { upserted: n, dailyCounts: c, total: Object.keys(seen).length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  persistFirstSeenFromDisk()
    .then((r) => console.log("persist-first-seen:", JSON.stringify(r)))
    .catch((e) => { console.error("persist-first-seen failed: " + e.message); process.exit(1); });
}
