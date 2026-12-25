// Harmonized national schema layer.
// Raw state feeds are normalized to one record shape in fetch_states.py
// (id,name,dba,address,city,county,area,permitType,status,date,phone,zip).
// This module adds the cross-state semantics the national product needs:
// venue_category, status_stage, and event_type, derived from the decoded
// permit name + raw status so every state filters the same way.
const CATEGORY_RULES = [
  // NC ABC codes, AZ DLLC series, FL DBPR series + OH DOLC classes (code-specific, match first)
  [/mixed beverages hotel|series 11|011 hotel/i, "Hotel"],
  [/mixed beverages bar|series 6 bar|006 bar|series 7|007 beer/i, "Bar / on-premise"],
  [/mixed beverages restaurant|series 12|012 restaurant/i, "Restaurant"],
  [/off-premises (malt|unfortified|fortified)|series 10|010 beer and wine store/i, "Grocery"],
  [/series 9 liquor store|009 liquor store/i, "Liquor / package store"],
  [/mobile bar/i, "Caterer / event venue"],
  [/brown bagging|byob|common area entertainment/i, "Bar / on-premise"],
  [/interim permit/i, "Bar / on-premise"],
  [/wine shop|malt beverage shop/i, "Retail (off-premise)"],
  [/\b3PS\b|liquor package/i, "Liquor / package store"],
  [/\b[12]APS\b|beer and wine package|beer package/i, "Grocery"],
  [/\b13CT\b/i, "Caterer / event venue"],
  [/\b11C(G)?\b|golf club/i, "Private club"],
  [/\b5COP\b|hotel\/motel/i, "Hotel"],
  [/\b[12478]COP\b/i, "Restaurant"],
  [/\bD-5A\b/i, "Hotel"],
  [/\bD-5I\b/i, "Restaurant"],
  [/\bC-[12]X?\b|carryout/i, "Retail (off-premise)"],
  [/\bA-[123]/i, "Producer (brewery/winery/distillery)"],
  [/\bD-[1-9]/i, "Bar / on-premise"],
  [/hotel|lodging/i, "Hotel"],
  [/grocery|supermarket|drug store/i, "Grocery"],
  [/package store|liquor store|off-sale general|off-premise.*liquor|original package/i, "Liquor / package store"],
  [/off-sale|off-premise|to go|retail dealer.*off/i, "Retail (off-premise)"],
  [/cater/i, "Caterer / event venue"],
  [/banquet|event venue|wedding/i, "Event venue"],
  [/brew|winery|winegrower|distill|manufacturer/i, "Producer (brewery/winery/distillery)"],
  [/private club|club/i, "Private club"],
  [/restaurant|eating place|cafe|food|snack bar|rest lounge|takeout/i, "Restaurant"],
  [/bar|tavern|nightclub|public premises|mixed beverage|on-premise|on-sale|retail by drink|fermented malt|beer & wine \(city\)|late hours/i, "Bar / on-premise"],
  [/specially designated distributor/i, "Liquor / package store"],
  [/wine only|special legislation/i, "Bar / on-premise"],
  [/distributor|wholesale/i, "Distributor / wholesale"],
  [/brand registration/i, "Brand registration (non-venue)"],
  [/tobacco/i, "Tobacco (non-venue)"],
  [/shipper|carrier|transport|import personal|direct shipment|importer/i, "Shipper / carrier (non-venue)"],
  [/specialty establishment/i, "Retail (off-premise)"],
  [/plenary retail consumption|consumption on premises|liquor by the drink.*(restaurant|limited service)|class c\b/i, "Restaurant"],
  [/plenary retail distribution|package goods|retail package store|\bsdd\b/i, "Liquor / package store"],
  [/wine in grocery|\bsdm\b|limited retail distribution/i, "Grocery"],
  [/hotel\/motel license|b-hotel|a-hotel/i, "Hotel"],
  [/club license|not-for-profit club/i, "Private club"],
  [/theater license/i, "Event venue"],
];
export function venueCategory(permitName, permitType) {
  const s = `${permitName || ""} ${permitType || ""}`;
  for (const [re, cat] of CATEGORY_RULES) if (re.test(s)) return cat;
  return "Other / unclassified";
}
export function statusStage(status, feedKind) {
  const s = String(status || "").toLowerCase();
  if (/out of business|closed|expired|cancel|denied|withdrawn|revoked/.test(s)) return "closed";
  if (feedKind === "newly-issued") return "issued"; // e.g. NJ new-operator transfers are issued licenses
  if (/transfer|assumption/.test(s)) return "transfer";
  if (/conditionally approved|approved for provisional|provisional/.test(s)) return "conditionally_approved";
  if (/final inspection/.test(s)) return "final_inspection";
  if (/hearing|reconsideration|protest/.test(s)) return "hearing";
  if (/pending/.test(s)) return "in_review";
  if (/issued|recently approved|active/.test(s) || feedKind === "newly-issued") return "issued";
  if (/received|intake|new application|application accepted/.test(s)) return "intake";
  if (/incomplete|deficiency/.test(s)) return "incomplete";
  if (/review|pending|placard|approval needed|no action/.test(s)) return "in_review";
  return "in_review";
}
export function eventType(status, feedKind) {
  const stage = statusStage(status, feedKind);
  if (stage === "transfer") return "transfer";
  if (stage === "issued") return "newly_issued";
  if (stage === "closed") return "closed";
  return "new_application";
}
export const OPEN_STAGES = ["intake", "incomplete", "in_review", "hearing", "conditionally_approved", "final_inspection", "transfer"];
// Standalone non-venue permits (tobacco-only, shipper/carrier/importer):
// no opening venue/budget to sell into. Filtered from delivered CSVs and
// published counts after location dedupe (so a tobacco permit merged into
// a real venue row survives as a secondary permit); raw records stay in
// private/states + the historical library. VA audit 2026-12-24: 57/266
// monthly-window rows were non-venue and unenriched, diluting quality.
export const NON_VENUE_CATEGORIES = new Set(["Tobacco (non-venue)", "Shipper / carrier (non-venue)", "Brand registration (non-venue)"]);
export function isNonVenueCategory(category) { return NON_VENUE_CATEGORIES.has(category); }

// Row-level non-venue check: some feeds carry the non-venue marker outside
// the permit type — CT brand registrations put "LIQUOR BRAND REGISTRATION"
// in the address field (55 rows, permit code LBD) with Hartford as city.
// Those are supplier brand filings, not opening venues.
export function isNonVenueRow(row, category) {
  if (isNonVenueCategory(category)) return true;
  const marker = `${row?.address || ""} ${row?.permitType || ""} ${row?.name || ""}`;
  return /liquor brand registration|brand registration only/i.test(marker);
}

// ZIP extraction: PA premises addresses embed ", CITY PA 17070-2311" with
// the zip field empty (730/755 rows). Extract ZIP (keep ZIP+4) and strip
// the trailing city/state/ZIP from the street address so delivery CSVs and
// any future mailer get clean street/city/ZIP fields. WA/TN feeds publish
// no ZIP at all (street + city only) — mailer address verification
// (USPS CASS/DPV via vendor) fills ZIP at send time; do not guess it here.
const ZIP_TAIL_RE = /,\s*[^,]+?\s+[A-Z]{2}\s+(\d{5}(?:-\d{4})?)\s*$/;
export function extractZip(address, zip) {
  const z = String(zip || "").trim();
  if (/^\d{5}(-\d{4})?$/.test(z)) return z;
  const m = String(address || "").match(ZIP_TAIL_RE) || String(address || "").match(/\b(\d{5}(?:-\d{4})?)\s*$/);
  return m ? m[1] : z;
}
export function normalizeAddressFields(row) {
  const zip = extractZip(row?.address, row?.zip);
  let address = String(row?.address || "").trim();
  if (zip && ZIP_TAIL_RE.test(address)) address = address.replace(ZIP_TAIL_RE, "").trim();
  return { ...row, address, zip };
}
