// Vendor filters for the free masked sample (email + CSV).
// Rows stay the public redacted samples already published in states-summary.json.
// Venue category is derived from the permit type with the same rules as the site.

import { venueCategory } from "./harmonize.mjs";
import { STATES } from "./states-meta.mjs";

export const VENDOR_TYPES = ["pos", "merchant", "distributor", "kitchen", "construction", "insurance", "other"];

export const MIN_FILTERED_ROWS = 3;

const ON_PREMISE = new Set([
  "Restaurant",
  "Bar / on-premise",
  "Hotel",
  "Private club",
  "Caterer / event venue",
  "Event venue",
]);

const FOOD_SERVICE = new Set([
  "Restaurant",
  "Hotel",
  "Caterer / event venue",
  "Event venue",
]);

const NON_VENUE = new Set([
  "Tobacco (non-venue)",
  "Shipper / carrier (non-venue)",
  "Brand registration (non-venue)",
  "Distributor / wholesale",
]);

export const VENDOR_LABELS = {
  pos: "POS systems",
  merchant: "Merchant services",
  distributor: "Beverage distributor",
  kitchen: "Kitchen / hood equipment",
  construction: "Construction / build-out trades",
  insurance: "Commercial insurance",
  other: "Other",
};

export const VENDOR_RULES = {
  pos: "On-premise restaurants, bars, hotels, private clubs, and caterers or event venues.",
  merchant: "Same as POS: on-premise restaurants, bars, hotels, private clubs, and caterers or event venues.",
  distributor: "Same as POS: on-premise restaurants, bars, hotels, private clubs, and caterers or event venues.",
  kitchen: "Food-serving permits: restaurants, hotels, caterers or event venues, plus on-premise bar permits. Texas mixed-beverage and wine/beer permits cover both restaurants and bars, so those on-premise permits are included.",
  construction: "All new venues, except temporary nonprofit events and non-venue permits.",
  insurance: "All new venues, except temporary nonprofit events and non-venue permits.",
  other: "No venue filter. The usual state or metro sample.",
};

const DECODERS = Object.fromEntries(
  STATES.map((st) => [st.code, new Map((st.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]))]),
);

export function normalizeVendor(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return null;
  if (v === "trades" || v === "build-out" || v === "buildout") return "construction";
  if (VENDOR_TYPES.includes(v)) return v;
  return "other";
}

// Codes whose decoder text is clear, but the shared category rules leave them unclassified.
const CODE_OVERRIDES = {
  TX: {
    bg: "Bar / on-premise",
    nt: "Temporary event",
  },
  CT: {
    "liq-on": "Bar / on-premise",
    liqf: "Distributor / wholesale",
  },
  WA: {
    "beer/wine rest - beer/wine": "Restaurant",
  },
  NJ: {
    "34": "Bar / on-premise",
  },
};

export function categoryOf(state, permitType) {
  const raw = String(permitType || "").trim();
  const override = CODE_OVERRIDES[state]?.[raw.toLowerCase()];
  if (override) return override;
  const decoded = raw
    .split(/\s*\+\s*/)
    .map((part) => DECODERS[state]?.get(part.toLowerCase()) || part)
    .join(" ");
  return venueCategory(decoded, raw);
}

function isTemporaryEvent(permitType, status, category) {
  const s = (String(permitType || "") + " " + String(status || "") + " " + String(category || "")).toLowerCase();
  return /\bnt\b|temporary event|nonprofit entity temporary/.test(s);
}

export function vendorWantsRow(vendor, state, row) {
  if (!vendor || vendor === "other") return true;
  const category = categoryOf(state, row.permitType);
  if (NON_VENUE.has(category)) return false;
  if (vendor === "construction" || vendor === "insurance") return !isTemporaryEvent(row.permitType, row.status, category);
  // Texas mixed-beverage and wine/beer permits cover both restaurants and bars,
  // so kitchen/hood includes on-premise bar permits as well as food-serving permits.
  if (vendor === "kitchen") return FOOD_SERVICE.has(category) || category === "Bar / on-premise";
  if (vendor === "pos" || vendor === "merchant" || vendor === "distributor") return ON_PREMISE.has(category);
  return true;
}

export function rowKey(r) {
  return [r.name, r.permitType, r.city, r.area, r.status, r.date].join("|");
}

export function collectRows(stateData, metro) {
  if (!stateData) return [];
  const source = metro && metro !== "statewide"
    ? (stateData.metros?.[metro]?.samples || [])
    : [...(stateData.samples || []), ...Object.values(stateData.metros || {}).flatMap((m) => m?.samples || [])];
  const seen = new Set();
  const rows = [];
  for (const r of source) {
    const key = rowKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(r);
  }
  return rows;
}

/** Statewide pool used when a metro/vendor filter is too thin. */
export function statePool(stateData) {
  return collectRows(stateData, "statewide");
}

export function selectSampleRows({ stateData, state, metro, vendor }) {
  const scoped = collectRows(stateData, metro);
  const wantsFilter = vendor && vendor !== "other";
  if (!wantsFilter) {
    return { rows: scoped, filtered: false, fallback: false, matched: scoped.length };
  }
  const matched = scoped.filter((r) => vendorWantsRow(vendor, state, r));
  if (matched.length >= MIN_FILTERED_ROWS) {
    return { rows: matched, filtered: true, fallback: false, matched: matched.length };
  }
  const fallback = statePool(stateData);
  return { rows: fallback, filtered: true, fallback: true, matched: matched.length };
}
