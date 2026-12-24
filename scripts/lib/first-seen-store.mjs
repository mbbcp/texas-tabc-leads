// Durable first-seen tracking in Supabase (lead_first_seen /
// lead_daily_counts). data/seen-ids.json is not committed by the daily
// workflow, so without this the history resets every CI run.
// All functions no-op / return null when SUPABASE_URL +
// SUPABASE_SERVICE_ROLE_KEY are absent (local dev), and callers treat
// failures as non-fatal: the JSON file remains the fallback.

const PAGE = 1000;
const BATCH = 500;

/** Merge two [firstSeen, source] entries; returns the winner.
 *  Rules: a filing "date" beats "observed" beats "backfill"
 *  (backfill upgrades to date once a filing date appears); within the
 *  same source the earliest date wins. */
export function mergeEntry(a, b) {
  if (!a) return b;
  if (!b) return a;
  const rank = { date: 3, observed: 2, backfill: 1 };
  if (rank[a[1]] !== rank[b[1]]) return rank[a[1]] > rank[b[1]] ? a : b;
  return a[0] <= b[0] ? a : b;
}

/** Merge remote rows [{record_hash,state,first_seen,source}] into the
 *  local seen map (hash -> [date, source]) and state map.
 *  Returns hashes whose local entry changed (need upsert back). */
export function mergeRemote(seen, seenState, rows) {
  const changed = [];
  for (const r of rows) {
    const incoming = [r.first_seen, r.source];
    const winner = mergeEntry(seen[r.record_hash], incoming);
    // Local entry beats remote -> push local back up.
    if (seen[r.record_hash] && winner === seen[r.record_hash] &&
        (winner[0] !== incoming[0] || winner[1] !== incoming[1])) changed.push(r.record_hash);
    seen[r.record_hash] = winner;
    if (r.state && !seenState[r.record_hash]) seenState[r.record_hash] = r.state;
  }
  return changed;
}

function sb(env, path, init = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
}

export function supabaseEnv(env = process.env) {
  return env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY ? env : null;
}

/** Load the full first-seen map from Supabase (paginated).
 *  Returns rows array, or null when env absent. Throws on HTTP error. */
export async function loadRemoteFirstSeen(env = process.env) {
  if (!supabaseEnv(env)) return null;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const res = await sb(env, "lead_first_seen?select=record_hash,state,first_seen,source&order=record_hash", {
      headers: { Range: `${from}-${from + PAGE - 1}` },
    });
    if (!res.ok) throw new Error(`lead_first_seen load HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

/** Upsert the given hashes from seen/seenState. Returns count written. */
export async function upsertFirstSeen(env, seen, seenState, hashes) {
  if (!supabaseEnv(env) || !hashes.length) return 0;
  let written = 0;
  const uniq = [...new Set(hashes)];
  for (let i = 0; i < uniq.length; i += BATCH) {
    const body = uniq.slice(i, i + BATCH).map((h) => ({
      record_hash: h,
      state: seenState[h] || null,
      first_seen: seen[h][0],
      source: seen[h][1],
      updated_at: new Date().toISOString(),
    }));
    const res = await sb(env, "lead_first_seen?on_conflict=record_hash", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`lead_first_seen upsert HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    written += body.length;
  }
  return written;
}

/** Upsert daily per-state counts: [{date,state,pending,issued,new_last30,total}] */
export async function upsertDailyCounts(env, rows) {
  if (!supabaseEnv(env) || !rows.length) return 0;
  const res = await sb(env, "lead_daily_counts?on_conflict=date,state", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`lead_daily_counts upsert HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return rows.length;
}
