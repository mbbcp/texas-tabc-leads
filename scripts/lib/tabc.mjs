// Shared TABC data helpers used by the sync, export, and delivery scripts.
// Source: Texas Open Data Portal, "Pending Original New Primary and Subordinate
// License Application(s)" published by the Texas Alcoholic Beverage Commission.
import { LOOKUP_COLUMNS, lookupUrls } from "./lookup-urls.mjs";

export const SOURCE_URL = "https://data.texas.gov/resource/mxm5-tdpj.json";
export const SOURCE_PAGE = "https://data.texas.gov/dataset/Pending-Original-New-Primary-and-Subordinate-Licen/mxm5-tdpj";
export const SOURCE_META = "https://data.texas.gov/api/views/mxm5-tdpj.json";

// Official TABC license/permit type names (tabc.texas.gov license & permit types).
export const LICENSE_TYPES = {
  MB: "Mixed Beverage Permit",
  FB: "Food and Beverage Certificate",
  BG: "Wine and Malt Beverage Retailer's Permit",
  BQ: "Wine and Malt Beverage Retailer's Off-Premise Permit",
  LH: "Late Hours Certificate",
  Q: "Wine-Only Package Store Permit",
  P: "Package Store Permit",
  BE: "Retail Dealer's On-Premise License",
  NT: "Nonprofit Entity Temporary Event Permit",
  G: "Winery Permit",
  N: "Private Club Registration Permit",
  W: "Wholesaler's Permit",
  LP: "Local Distributor's Permit",
  BF: "Retail Dealer's Off-Premise License",
  BW: "Brewer's License",
  BB: "General Distributor's License",
  S: "Nonresident Seller's Permit",
  C: "Carrier's Permit",
  D: "Distiller's and Rectifier's Permit",
  "J/JD": "Bonded Warehouse Permit",
  SD: "Brewer's Self-Distribution License",
  FC: "Forwarding Center Authority",
  PR: "Promotional Permit",
  DS: "Out-of-State Winery Direct Shipper's Permit",
};

// Retail / on-premise venue types that usually mean a new bar, restaurant,
// store, or club is opening (useful segmentation for hospitality vendors).
export const RETAIL_VENUE_TYPES = new Set(["MB", "BG", "BQ", "BE", "BF", "P", "Q", "N", "G", "BW"]);

export const METROS = [
  { slug: "houston", name: "Houston", county: "Harris", label: "Houston (Harris County)" },
  { slug: "dallas", name: "Dallas", county: "Dallas", label: "Dallas County" },
  { slug: "austin", name: "Austin", county: "Travis", label: "Austin (Travis County)" },
  { slug: "san-antonio", name: "San Antonio", county: "Bexar", label: "San Antonio (Bexar County)" },
  { slug: "fort-worth", name: "Fort Worth", county: "Tarrant", label: "Fort Worth (Tarrant County)" },
];

export const TRACKED_COUNTIES = ["Harris", "Dallas", "Travis", "Bexar", "Tarrant", "Collin", "Denton", "Williamson", "Hidalgo", "El Paso"];

export function licenseName(code) {
  return LICENSE_TYPES[code] || (code ? `TABC license type ${code}` : "Unknown");
}

export function dateOnly(v) {
  return v ? String(v).slice(0, 10) : "";
}

export async function fetchJson(url, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "LiquorPermitLeads/1.0 (+data sync)" } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

/** Fetch every pending application row from the live TABC dataset. */
export async function fetchPendingApplications() {
  const rows = [];
  const page = 5000;
  for (let offset = 0; ; offset += page) {
    const batch = await fetchJson(`${SOURCE_URL}?$limit=${page}&$offset=${offset}&$order=application_id`);
    rows.push(...batch);
    if (batch.length < page) break;
  }
  if (rows.length === 0) throw new Error("TABC dataset returned 0 rows; refusing to publish empty data.");
  return rows;
}

export async function fetchSourceUpdatedAt() {
  try {
    const meta = await fetchJson(SOURCE_META, 2);
    return meta.rowsUpdatedAt ? new Date(meta.rowsUpdatedAt * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

export function countyOf(r) {
  if (r.county) return r.county.trim();
  if (r.state && r.state !== "TX") return "Out of state";
  return "Unknown";
}

function daysAgoIso(days, now = new Date()) {
  const d = new Date(now.getTime() - days * 86400000);
  return d.toISOString().slice(0, 10);
}

function countBy(rows, fn) {
  const m = new Map();
  for (const r of rows) {
    const k = fn(r);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

export function summarizeRows(rows, now = new Date()) {
  const d30 = daysAgoIso(30, now);
  const d90 = daysAgoIso(90, now);
  const filed = (r) => dateOnly(r.submission_date || r.application_submission_date);
  const primary = rows.filter((r) => !r.subordinate_license_id);
  return {
    total: rows.length,
    primaryApplications: primary.length,
    subordinateApplications: rows.length - primary.length,
    retailVenueApplications: rows.filter((r) => RETAIL_VENUE_TYPES.has(r.license_type)).length,
    filedLast30Days: rows.filter((r) => filed(r) >= d30).length,
    filedLast90Days: rows.filter((r) => filed(r) >= d90).length,
    statuses: Object.fromEntries(countBy(rows, (r) => r.applicationstatus || "Unknown")),
    licenseTypes: countBy(rows, (r) => r.license_type || "Unknown").map(([code, count]) => ({
      code,
      name: licenseName(code),
      count,
      subordinate: rows.some((r) => r.license_type === code && r.subordinate_license_id),
    })),
    topCities: countBy(rows.filter((r) => r.city), (r) => titleCase(r.city)).slice(0, 8).map(([city, count]) => ({ city, count })),
  };
}

export function titleCase(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\bMc([a-z])/g, (m, c) => "Mc" + c.toUpperCase());
}

/** Public, redacted preview row: no street address, ZIP, owner, phone, or IDs. */
export function redactRow(r) {
  return {
    filed: dateOnly(r.submission_date || r.application_submission_date),
    tradeName: (() => { const t = r.trade_name ? r.trade_name.trim() : ""; const addr = String(r.address || "").trim(); if (!t) return "Not listed"; if (addr && t.toLowerCase().includes(addr.toLowerCase())) return "Not listed"; if (/^\d+\s+.+\b(st|street|blvd|rd|road|ave|avenue|dr|drive|ln|lane|way|hwy|pkwy|cir|ct|court|pl|place)\b/i.test(t)) return "Not listed"; return t; })(),
    licenseType: r.license_type || "",
    licenseName: licenseName(r.license_type),
    city: r.city ? titleCase(r.city) : "",
    county: countyOf(r),
    status: r.applicationstatus || "",
  };
}

function newestFirst(rows) {
  return [...rows].sort((a, b) => {
    const da = dateOnly(a.submission_date || a.application_submission_date);
    const db = dateOnly(b.submission_date || b.application_submission_date);
    return db.localeCompare(da) || String(b.application_id).localeCompare(String(a.application_id));
  });
}

export function buildPublicSummary(rows, sourceUpdatedAt, now = new Date()) {
  const byCounty = new Map();
  for (const r of rows) {
    const c = countyOf(r);
    if (!byCounty.has(c)) byCounty.set(c, []);
    byCounty.get(c).push(r);
  }
  const counties = [...byCounty.entries()]
    .map(([county, list]) => ({ county, ...summarizeRows(list, now) }))
    .sort((a, b) => b.total - a.total || a.county.localeCompare(b.county));

  const metros = {};
  for (const m of METROS) {
    const list = byCounty.get(m.county) || [];
    metros[m.slug] = {
      ...m,
      ...summarizeRows(list, now),
      samples: newestFirst(list).slice(0, 12).map(redactRow),
    };
  }

  const sorted = newestFirst(rows);
  return {
    brand: "Liquor Permit Leads",
    source: {
      name: "Texas Alcoholic Beverage Commission – Pending Original New Primary and Subordinate License Application(s)",
      datasetId: "mxm5-tdpj",
      api: SOURCE_URL,
      page: SOURCE_PAGE,
      sourceUpdatedAt,
    },
    generatedAt: now.toISOString(),
    statewide: {
      ...summarizeRows(rows, now),
      countyCount: counties.filter((c) => c.county !== "Out of state" && c.county !== "Unknown").length,
      samples: sorted.slice(0, 40).map(redactRow),
    },
    trackedCounties: TRACKED_COUNTIES.map((county) => ({
    county,
    total: (byCounty.get(county) || []).length,
    samples: newestFirst(byCounty.get(county) || []).slice(0, 8).map(redactRow),
  })),
    counties: counties.map(({ county, total, primaryApplications, filedLast30Days }) => ({ county, total, primaryApplications, filedLast30Days })),
    metros,
  };
}

export const PAID_COLUMNS = [
  ["application_id", "Application ID"],
  ["primary_license_id", "Primary License ID"],
  ["subordinate_license_id", "Subordinate License ID"],
  ["license_type", "License Type Code"],
  ["license_name", "License Type"],
  ["application_kind", "Application Kind"],
  ["applicationstatus", "Application Status"],
  ["submission_date", "Filing Date"],
  ["trade_name", "Trade Name"],
  ["owner", "Owner / Legal Entity"],
  ["address", "Street Address"],
  ["address_2", "Address Line 2"],
  ["city", "City"],
  ["county", "County"],
  ["state", "State"],
  ["zip", "ZIP"],
  ["proposed_loc_line_1", "Proposed Location"],
  ["proposed_city", "Proposed City"],
  ["proposed_county", "Proposed County"],
  ...LOOKUP_COLUMNS,
];

function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Full (unredacted) CSV for paying subscribers only. */
export function toPaidCsv(rows, { county } = {}) {
  let list = rows;
  if (county && county !== "statewide") {
    const metro = METROS.find((m) => m.slug === county || m.county.toLowerCase() === String(county).toLowerCase());
    const target = (metro ? metro.county : county).toLowerCase();
    list = rows.filter((r) => countyOf(r).toLowerCase() === target);
  }
  const sorted = newestFirst(list);
  const lines = [PAID_COLUMNS.map(([, h]) => csvCell(h)).join(",")];
  for (const r of sorted) {
    const rec = {
      ...r,
      license_name: licenseName(r.license_type),
      application_kind: r.subordinate_license_id ? "Subordinate (certificate/authority)" : "Primary",
      submission_date: dateOnly(r.submission_date || r.application_submission_date),
      county: countyOf(r),
      zip: r.zip ? String(r.zip).slice(0, 5) : "",
    };
    Object.assign(rec, lookupUrls("TX", {
      name: r.trade_name || r.owner || "", dba: "",
      address: [r.address, r.address_2].filter(Boolean).join(", "), city: r.city || "", zip: rec.zip,
    }));
    if (r.owner) rec.entity_lookup_url = lookupUrls("TX", { name: r.owner }).entity_lookup_url;
    lines.push(PAID_COLUMNS.map(([k]) => csvCell(rec[k])).join(","));
  }
  return { csv: lines.join("\r\n") + "\r\n", count: sorted.length };
}
