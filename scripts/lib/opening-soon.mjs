// Opening-soon metro pages (LPL, 2026-12-31).
// Builds the REDACTED per-metro data block used by the "opening soon" metro
// template: new venues in the last 7 / 30 days, a plain-English business-type
// breakdown, top cities, and the 10 most recent venues with masked names.
// Only masked names, business type, city, 5-digit ZIP and dates are kept.
// No street addresses, phones, owners, record IDs or full names.

// Same masking as the free sample rows in scripts/sync-states.mjs.
export function maskName(name) {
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

// A business name that is really a street address (seen in some feeds) is
// never shown, even masked.
const looksLikeAddress = (name) => /^\s*\d+\s+\S/.test(String(name || ""));

const TX_TYPES = {
  MB: "Bar or restaurant serving liquor, beer and wine",
  BG: "Bar or restaurant serving beer and wine",
  BE: "Bar or restaurant serving beer",
  BQ: "Beer and wine store (to go)",
  BF: "Beer store (to go)",
  P: "Liquor store",
  Q: "Wine-only package store",
  N: "Private club",
  NT: "Nonprofit temporary event",
  LH: "Bar or restaurant with late hours",
  FB: "Restaurant (food and beverage)",
  G: "Winery",
  BW: "Brewery",
  D: "Distillery",
  W: "Wholesaler",
  LP: "Local distributor",
  BB: "Distributor",
};
const TX_FOOD = {
  MB: "Restaurant serving liquor, beer and wine",
  BG: "Restaurant serving beer and wine",
  BE: "Restaurant serving beer",
};

const alsoCodes = (r) => String(Array.isArray(r.alsoPermits) ? r.alsoPermits.join(" ") : r.alsoPermits || "")
  .split(/;/)
  .map((s) => (s.trim().match(/^([A-Z/]+)/) || [])[1])
  .filter(Boolean);

// Plain-English business type for one venue. Texas uses its permit codes plus
// the merged Food and Beverage certificate (a food-sales signal => restaurant).
// Other states fall back to the harmonized venue category, then the decoded name.
export function businessTypeLabel(st, r, { categoryOf, nameOf } = {}) {
  const code = String(r.permitType || "").trim().toUpperCase();
  if (st.code === "TX") {
    const also = alsoCodes(r);
    if (TX_FOOD[code] && also.includes("FB")) return TX_FOOD[code];
    if (TX_TYPES[code]) return TX_TYPES[code];
  }
  const cat = categoryOf ? categoryOf(r) : "";
  if (cat && !/other|unclassified/i.test(cat)) return cat;
  const decoded = nameOf ? nameOf(r) : "";
  if (decoded && decoded.toUpperCase() !== code) return decoded;
  return "Other venue";
}

const zip5 = (z) => {
  const d = String(z || "").replace(/\D/g, "");
  return d.length >= 5 ? d.slice(0, 5) : "";
};

const titleCase = (s) => {
  const t = String(s || "").trim();
  if (!t) return "";
  if (t !== t.toUpperCase() && t !== t.toLowerCase()) return t;
  return t.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
};

function countBy(rows, fn) {
  const m = new Map();
  for (const r of rows) {
    const k = fn(r);
    if (!k) continue;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

// rows: deduped venue rows for this metro, with firstSeen/firstSeenSource set.
export function metroOpeningBlock(st, rows, now, helpers = {}) {
  const d7 = new Date(now - 7 * 864e5).toISOString().slice(0, 10);
  const d30 = new Date(now - 30 * 864e5).toISOString().slice(0, 10);
  const stamp = (r) => r.firstSeen || r.date || "";
  const isNew = (r) => r.firstSeenSource !== "backfill" && stamp(r);
  const label = (r) => businessTypeLabel(st, r, helpers);
  const sorted = [...rows].sort((a, b) => (b.date || b.firstSeen || "").localeCompare(a.date || a.firstSeen || "") || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  const recent = [];
  const seen = new Set();
  for (const r of sorted) {
    const raw = r.name || r.dba || "";
    const k = raw + "|" + (r.city || "");
    if (seen.has(k)) continue;
    seen.add(k);
    recent.push({
      date: r.date || "",
      name: looksLikeAddress(raw) ? "Name withheld" : maskName(raw),
      type: label(r),
      city: titleCase(r.city),
      postal: zip5(r.zip),
    });
    if (recent.length >= 10) break;
  }
  return {
    newLast7: rows.filter((r) => isNew(r) && stamp(r) >= d7).length,
    newLast30: rows.filter((r) => isNew(r) && stamp(r) >= d30).length,
    businessTypes: countBy(rows, label).map(([type, count]) => ({ type, count })),
    topCities: countBy(rows, (r) => titleCase(r.city)).filter(([n]) => !/unknown|not listed/i.test(n)).slice(0, 8).map(([name, count]) => ({ name, count })),
    recent,
  };
}
