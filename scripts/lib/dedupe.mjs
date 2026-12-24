// Location-level dedupe (Michael, 2026-12-24): each location is one
// budget / one decision-maker. Secondary/subordinate applications and
// obvious duplicates at the same address count once, merged into the
// primary permit row. Clearly different operations at the same address
// (dissimilar business names, or different suite/unit) stay separate.
// Raw records are untouched in private/states + the historical library;
// this layer applies to delivered CSVs and published counts only.

const SUFFIX = { ST: "STREET", STR: "STREET", AVE: "AVENUE", AV: "AVENUE", BLVD: "BOULEVARD", RD: "ROAD", DR: "DRIVE", LN: "LANE", CT: "COURT", PL: "PLACE", HWY: "HIGHWAY", PKWY: "PARKWAY", CIR: "CIRCLE", SQ: "SQUARE", TRL: "TRAIL", TER: "TERRACE", EXPY: "EXPRESSWAY", FWY: "FREEWAY" };
const DIR = { N: "NORTH", S: "SOUTH", E: "EAST", W: "WEST", NE: "NORTHEAST", NW: "NORTHWEST", SE: "SOUTHEAST", SW: "SOUTHWEST" };
const UNIT_RE = /\b(?:STE|SUITE|UNIT|APT|APARTMENT|RM|ROOM|FL|FLOOR|BLDG|BUILDING|DEPT|LOT|SPACE|SPC|#)\s*\.?\s*([A-Z0-9][A-Z0-9-]*)/i;

export function normalizeAddress(address) {
  let s = String(address || "").toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  if (!s || /^(UNKNOWN|TBD|N\/A|NA|NONE|0+|NO PREMISES.*|OUT OF STATE.*)$/.test(s)) return { base: "", unit: "" };
  if (/BRAND REGISTRATION|NO PHYSICAL|MAILING ADDRESS ONLY/.test(s)) return { base: "", unit: "" };
  let unit = "";
  const m = s.match(UNIT_RE);
  if (m) { unit = m[1].replace(/-/g, ""); s = (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)).trim(); }
  // trailing bare unit like "123 MAIN ST 200" handled only if suite-like token present above
  const toks = s.split(" ").filter(Boolean).map((t, i, a) => {
    if (SUFFIX[t]) return SUFFIX[t];
    if (DIR[t] && (i === 0 || i === a.length - 1 || /^\d+$/.test(a[i - 1] || ""))) return DIR[t];
    return t;
  });
  // drop trailing directional-only / floor words left over
  return { base: toks.join(" ").trim(), unit };
}

const normCity = (c) => String(c || "").toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();

const NAME_STOP = new Set(["LLC", "INC", "CORP", "CORPORATION", "COMPANY", "CO", "LTD", "LP", "LLP", "THE", "AND", "&", "OF", "DBA", "ET", "AL"]);
export function nameTokens(name) {
  return new Set(String(name || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((t) => t && !NAME_STOP.has(t)));
}
function tokenSim(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0; for (const t of a) if (b.has(t)) inter++;
  return inter / Math.min(a.size, b.size); // containment
}
export function namesSimilar(r1, r2) {
  const sets1 = [nameTokens(r1.name), nameTokens(r1.dba)].filter((s) => s.size);
  const sets2 = [nameTokens(r2.name), nameTokens(r2.dba)].filter((s) => s.size);
  if (!sets1.length || !sets2.length) return true; // can't prove different operations
  for (const a of sets1) for (const b of sets2) if (tokenSim(a, b) >= 0.5) return true;
  return false;
}

// Clearly secondary/add-on permit types: subordinate certificates, Sunday,
// takeout/delivery, storage, tasting, endorsements, temporary events.
const SECONDARY_RE = /subordinate|food and beverage certificate|late hours|sunday|takeout|delivery permit|growler|storage|tasting|endorsement|duplicate bar|add-on|addon|temporary event|nonprofit entity temporary|event permit|picnic|special occasion|one.?time/i;
const SECONDARY_CODES = new Set(["FB", "LH", "NT", "D-6", "D6"]);
export function isSecondaryPermit(row, permitName = "") {
  const code = String(row.permitType || "").trim().toUpperCase();
  if (SECONDARY_CODES.has(code)) return true;
  // combined classes (OH D-5 + D-6, CA Type 47 + 58) are primary filings
  if (code.includes("+")) return false;
  return SECONDARY_RE.test(`${permitName} ${row.permitType || ""}`);
}

const CATEGORY_RANK = { "Hotel": 9, "Restaurant": 8, "Bar / on-premise": 8, "Liquor / package store": 7, "Grocery": 7, "Event venue": 6, "Caterer / event venue": 5, "Retail (off-premise)": 5, "Private club": 4, "Producer (brewery/winery/distillery)": 4, "Other / unclassified": 3, "Distributor / wholesale": 1, "Tobacco (non-venue)": 0, "Shipper / carrier (non-venue)": 0 };
function primaryScore(row, opts) {
  let s = 0;
  if (!isSecondaryPermit(row, opts.permitNameOf?.(row) || "")) s += 100;
  s += (CATEGORY_RANK[opts.categoryOf?.(row)] ?? 3) * 2;
  const stage = opts.stageOf?.(row) || "";
  if (stage && stage !== "issued" && stage !== "closed") s += 10; // pending > issued
  if (row.dba) s += 2;
  if (row.phone) s += 1;
  if (row.address) s += 1;
  return s;
}

/**
 * Dedupe rows (single state, rows carry .state). opts: permitNameOf,
 * categoryOf, stageOf callbacks. Returns { rows, merged, groups } where
 * kept rows gain alsoPermits (string), mergedCount, mergedIds.
 */
export function dedupeLocations(rows, opts = {}) {
  const groups = new Map();
  const singles = [];
  for (const r of rows) {
    const { base, unit } = normalizeAddress(r.address);
    const city = normCity(r.city);
    let key = null;
    if (base && city) key = `${r.state || ""}|${base}|${city}`;
    else if (base) key = `${r.state || ""}|${base}|`;
    else {
      // No usable address: only exact name+city duplicates merge.
      const nt = [...nameTokens(r.name || r.dba)].sort().join(" ");
      if (nt && city) key = `${r.state || ""}|NAME:${nt}|${city}`;
    }
    if (!key) { singles.push(r); continue; }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ r, unit });
  }
  const out = [...singles];
  let merged = 0, dupGroups = 0;
  for (const items of groups.values()) {
    if (items.length === 1) { out.push(items[0].r); continue; }
    // Cluster: same/compatible unit + similar names = one operation.
    const clusters = [];
    for (const it of items) {
      const hit = clusters.find((c) =>
        c.every((o) => (!o.unit || !it.unit || o.unit === it.unit)) &&
        c.some((o) => namesSimilar(o.r, it.r)));
      if (hit) hit.push(it); else clusters.push([it]);
    }
    for (const cluster of clusters) {
      if (cluster.length === 1) { out.push(cluster[0].r); continue; }
      dupGroups++;
      const sorted = [...cluster].sort((a, b) =>
        primaryScore(b.r, opts) - primaryScore(a.r, opts) ||
        String(a.r.date || "9999").localeCompare(String(b.r.date || "9999")) ||
        String(a.r.id || "").localeCompare(String(b.r.id || "")));
      const kept = { ...sorted[0].r };
      const others = sorted.slice(1).map((x) => x.r);
      merged += others.length;
      const types = [...new Set(others.map((o) => {
        const n = opts.permitNameOf?.(o);
        return n && n !== o.permitType ? `${o.permitType} (${n})` : String(o.permitType || "");
      }).filter(Boolean))];
      kept.alsoPermits = types.join("; ");
      kept.mergedCount = others.length;
      kept.mergedIds = others.map((o) => o.id).filter(Boolean);
      // earliest first-seen/date across the location wins
      const fsRows = cluster.map((x) => x.r).filter((r) => r.firstSeen)
        .sort((a, b) => (a.firstSeenSource === "backfill") - (b.firstSeenSource === "backfill") || a.firstSeen.localeCompare(b.firstSeen));
      if (fsRows.length) { kept.firstSeen = fsRows[0].firstSeen; if (fsRows[0].firstSeenSource) kept.firstSeenSource = fsRows[0].firstSeenSource; }
      if (!kept.phone) kept.phone = others.find((o) => o.phone)?.phone || "";
      if (!kept.dba) kept.dba = others.find((o) => o.dba)?.dba || "";
      out.push(kept);
    }
  }
  return { rows: out, merged, groups: dupGroups };
}
