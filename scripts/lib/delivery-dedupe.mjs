// Collapse duplicate active subscriptions for the same email + coverage
// into ONE delivery. A buyer with two rows (e.g. an old standard test sub
// plus a newer enriched sub for the same state) must get a single email
// carrying the best of both: enriched columns if any row has enrichment,
// full-library window if any row has annual/library access.
export function dedupeSubscribers(subs, coverageFor) {
  const groups = new Map();
  for (const s of subs) {
    const cov = coverageFor(s);
    const key = String(s.email || "").trim().toLowerCase() + "|" + cov.kind + "|" + cov.coverage;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const out = [];
  for (const rows of groups.values()) {
    if (rows.length === 1) { out.push({ ...rows[0], _mergedIds: [rows[0].id] }); continue; }
    // Primary = enriched first, then annual/library, then newest.
    const score = (s) => (s.enriched ? 4 : 0)
      + (String(s.billing_interval || "").toLowerCase() === "annual" ? 2 : 0)
      + (s.library_access ? 1 : 0);
    const sorted = [...rows].sort((a, b) => score(b) - score(a)
      || String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const primary = { ...sorted[0] };
    primary.enriched = rows.some((s) => !!s.enriched);
    primary.library_access = rows.some((s) => !!s.library_access);
    if (rows.some((s) => String(s.billing_interval || "").toLowerCase() === "annual")) {
      primary.billing_interval = "annual";
    }
    // Welcome if any row in the group has not had its welcome file yet.
    if (rows.some((s) => !s.welcome_sent_at)) primary.welcome_sent_at = null;
    // Cadence: explicit daily wins over weekly over plan default.
    primary.delivery_cadence = rows.some((s)=>s.delivery_cadence==='daily') ? 'daily' : rows.some((s)=>s.delivery_cadence==='weekly') ? 'weekly' : (primary.delivery_cadence || null);
    primary._mergedIds = rows.map((s) => s.id);
    out.push(primary);
  }
  return out;
}
