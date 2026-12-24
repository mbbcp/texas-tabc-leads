// Durable historical lead library in Supabase (lead_records +
// enrichment_cache). Every record ever seen accumulates here and is
// NEVER deleted when it drops off a feed — over years this becomes a
// historical openings + decision-maker contact library. Private JSON /
// archive snapshots are ephemeral in CI; this is the durable store.
// All functions no-op without SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY;
// callers treat failures as non-fatal.
import { createHash } from "node:crypto";
import { venueCategory, statusStage, eventType } from "./harmonize.mjs";
import { STATES } from "./states-meta.mjs";

const PAGE = 1000, BATCH = 500;
const DECODERS = Object.fromEntries(STATES.map((s) => [s.code, new Map((s.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]))]));
const FEED_KIND = Object.fromEntries(STATES.map((s) => [s.code, s.feedKind]));
export const recordHash = (state, id) => createHash("sha256").update(state + ":" + id).digest("hex").slice(0, 24);
export const supabaseEnv = (env = process.env) => (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY ? env : null);
const cleanDate = (d) => { const s = String(d || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const txt = (v) => (v == null || v === "" ? null : String(v));

/** Harmonized private row -> lead_records row. seen: hash->[date,source]. */
export function toLeadRecord(state, r, seen = {}, today = new Date().toISOString().slice(0, 10)) {
  const hash = recordHash(state, r.id || (r.name + "|" + r.address));
  const permitName = DECODERS[state]?.get(String(r.permitType || "").toLowerCase()) || r.permitType || "";
  return {
    record_hash: hash, state,
    name: txt(r.name), dba: txt(r.dba), address: txt(r.address), city: txt(r.city),
    county: txt(r.county), area: txt(r.area), permit_type: txt(r.permitType),
    status: txt(r.status), venue_category: venueCategory(permitName, r.permitType),
    status_stage: statusStage(r.status, FEED_KIND[state]),
    event_type: eventType(r.status, FEED_KIND[state]),
    source_date: cleanDate(r.date), phone: txt(r.phone), zip: txt(r.zip),
    first_seen: cleanDate(seen[hash]?.[0]) || cleanDate(r.date) || today,
    last_seen: today,
    status_history: [{ status: r.status || "", seen: today }],
    raw: r, updated_at: new Date().toISOString(),
  };
}

/** Merge incoming record with existing DB row: earliest first_seen wins,
 *  status_history appends only on status change. Pure (unit-tested). */
export function mergeLeadRecord(existing, incoming) {
  if (!existing) return incoming;
  const history = Array.isArray(existing.status_history) ? [...existing.status_history] : [];
  if (existing.status !== incoming.status) history.push({ status: incoming.status || "", seen: incoming.last_seen });
  return {
    ...incoming,
    first_seen: [existing.first_seen, incoming.first_seen].filter(Boolean).sort()[0] || incoming.first_seen,
    status_history: history.length ? history : incoming.status_history,
  };
}

function sb(env, path, init = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json", ...(init.headers || {}) },
  });
}
async function loadAll(env, table, select) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const res = await sb(env, `${table}?select=${select}&order=record_hash`, { headers: { Range: `${from}-${from + PAGE - 1}` } });
    if (!res.ok) throw new Error(`${table} load HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const page = await res.json(); rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}
async function upsert(env, table, rows) {
  let n = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const body = rows.slice(i, i + BATCH);
    const res = await sb(env, `${table}?on_conflict=record_hash`, {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${table} upsert HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    n += body.length;
  }
  return n;
}

/** Upsert current records into the library. Never deletes. */
export async function upsertLeadRecords(env, records) {
  if (!supabaseEnv(env) || !records.length) return 0;
  const existing = new Map((await loadAll(env, "lead_records", "record_hash,status,first_seen,status_history"))
    .map((r) => [r.record_hash, r]));
  return upsert(env, "lead_records", records.map((r) => mergeLeadRecord(existing.get(r.record_hash), r)));
}

/** Load enrichment_cache as local-file-shaped map hash -> entry. */
export async function loadEnrichmentCacheRemote(env = process.env) {
  if (!supabaseEnv(env)) return null;
  const rows = await loadAll(env, "enrichment_cache", "record_hash,state,entity_name,contacts,confidence,sources,enriched_at,model");
  return Object.fromEntries(rows.map((r) => [r.record_hash, {
    state: r.state, entity_name: r.entity_name, contacts: r.contacts,
    confidence: r.confidence, sources: r.sources, enriched_at: r.enriched_at, model: r.model,
  }]));
}

/** Local cache entry -> enrichment_cache row (contacts array normalized). */
export function toEnrichmentRow(hash, e) {
  const contacts = Array.isArray(e.contacts) ? e.contacts
    : [{ name: e.bestContact || e.name || "", role: e.contactRole || e.role || "",
         phone: e.contactPhone || e.phone || "", email: e.contactEmail || e.email || "",
         confidence: e.confidence || "", evidence: e.contactEvidence || e.evidence || "",
         email_verified: e.email_verified ?? e.emailVerified ?? null }];
  return { record_hash: hash, state: e.state || null, entity_name: e.entity_name || e.entityName || null,
    contacts, confidence: e.confidence || contacts[0]?.confidence || null,
    sources: Array.isArray(e.sources) ? e.sources : [], model: e.model || null,
    enriched_at: e.enriched_at || new Date().toISOString() };
}
export async function upsertEnrichmentCache(env, cacheMap) {
  if (!supabaseEnv(env)) return 0;
  const rows = Object.entries(cacheMap || {}).map(([h, e]) => toEnrichmentRow(h, e));
  return rows.length ? upsert(env, "enrichment_cache", rows) : 0;
}
