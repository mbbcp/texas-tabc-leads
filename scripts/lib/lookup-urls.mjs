// One-click lookup URL columns appended to every CSV row (subscriber files and free sample CSVs).
//   google_search_url  -> Google search for "<DBA or name>" <city> <state>
//   google_maps_url    -> Google Maps search for <DBA or name> <address> <city> <state> <zip>
//   entity_lookup_url  -> state business-entity / LLC lookup for the legal entity name
// Plain JavaScript (no Node APIs) so the same file is shared by the Node delivery scripts and the
// Cloudflare Pages Functions.

export const LOOKUP_COLUMNS = [
  ["google_search_url", "google_search_url"],
  ["google_maps_url", "google_maps_url"],
  ["entity_lookup_url", "entity_lookup_url"],
];

// States whose "dba" field holds the legal entity / licensee and whose "name" field is the trade name.
const DBA_IS_LEGAL = new Set(["VA", "PA", "CT", "IN", "CO", "MO", "FL", "OH", "NJ"]);
// California: "name" is the primary (legal) name and "dba" is the trade name.
const NAME_IS_LEGAL_DBA_IS_TRADE = new Set(["CA", "NC", "AZ", "IL", "MI", "TN"]); // NC corporation/trade name; AZ licensee/premise DBA

const clean = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const quote = (s) => '"' + s.replace(/"/g, "") + '"';

/** Public-facing name (trade name / DBA when known, otherwise the business name). */
export function displayName(state, r) {
  const st = String(state || "").toUpperCase();
  const name = clean(r.name), dba = clean(r.dba);
  if (NAME_IS_LEGAL_DBA_IS_TRADE.has(st)) return dba || name;
  return name || dba;
}

/** Legal entity name used for the state registry lookup. */
export function entityName(state, r) {
  const st = String(state || "").toUpperCase();
  const name = clean(r.name), dba = clean(r.dba);
  if (DBA_IS_LEGAL.has(st)) return dba || name;
  return name || dba;
}

const google = (q) => "https://www.google.com/search?q=" + encodeURIComponent(q);
const siteSearch = (domain, entity) => google("site:" + domain + (entity ? " " + quote(entity) : ""));

// Official state business-entity registries for the covered states.
// TX: the Comptroller franchise-tax account search accepts a GET "name" parameter and returns the
//     matching entity (name, taxpayer number) directly.
// All others are POST- or JavaScript-only search apps, so we use a Google "site:" search scoped to the
// official registry domain plus the quoted entity name, which surfaces the registry record in one click.
export const ENTITY_REGISTRY = {
  TX: { strategy: "direct-get", url: (e) => "https://comptroller.texas.gov/data-search/franchise-tax?name=" + encodeURIComponent(e) },
  CA: { strategy: "google-site", domain: "bizfileonline.sos.ca.gov" },
  NY: { strategy: "google-site", domain: "apps.dos.ny.gov" },
  PA: { strategy: "google-site", domain: "file.dos.pa.gov" },
  CO: { strategy: "google-site", domain: "sos.state.co.us" },
  WA: { strategy: "google-site", domain: "ccfs.sos.wa.gov" },
  VA: { strategy: "google-site", domain: "cis.scc.virginia.gov" },
  CT: { strategy: "google-site", domain: "service.ct.gov" },
  IN: { strategy: "google-site", domain: "bsd.sos.in.gov" },
  MO: { strategy: "google-site", domain: "bsd.sos.mo.gov" },
  FL: { strategy: "google-site", domain: "search.sunbiz.org" },
  OH: { strategy: "google-site", domain: "businesssearch.ohiosos.gov" },
  NC: { strategy: "google-site", domain: "sosnc.gov" },
  AZ: { strategy: "google-site", domain: "azcc.gov" },
  IL: { strategy: "google-site", domain: "ilsos.gov" },
  MI: { strategy: "google-site", domain: "michigan.gov" },
  TN: { strategy: "google-site", domain: "tnbear.tn.gov" },
  NJ: { strategy: "google-site", domain: "njportal.com" },
};

export function entityLookupUrl(state, entity) {
  const st = String(state || "").toUpperCase();
  const reg = ENTITY_REGISTRY[st];
  const e = clean(entity);
  if (!reg) return siteSearch("sos." + st.toLowerCase() + ".gov", e);
  if (reg.strategy === "direct-get") return e ? reg.url(e) : "https://comptroller.texas.gov/taxes/franchise/account-status/search";
  return siteSearch(reg.domain, e);
}

/**
 * Build the three lookup URLs for a normalized record.
 * r: { name, dba, address, city, zip, state }
 * opts.redacted: public sample rows (masked names, no street address) -> searches use city + state only.
 */
export function lookupUrls(state, r, opts = {}) {
  const st = String(state || r.state || "").toUpperCase();
  const city = clean(r.city);
  const zip = clean(r.zip).slice(0, 5);
  if (opts.redacted) {
    const place = [city, st].filter(Boolean).join(" ");
    return {
      google_search_url: google([place, "liquor license"].filter(Boolean).join(" ")),
      google_maps_url: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(place),
      entity_lookup_url: entityLookupUrl(st, ""),
    };
  }
  const display = displayName(st, r);
  const searchQ = [display ? quote(display) : "", city, st].filter(Boolean).join(" ");
  const mapsQ = [display, clean(r.address), city, st, zip].filter(Boolean).join(" ");
  return {
    google_search_url: google(searchQ),
    google_maps_url: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(mapsQ),
    entity_lookup_url: entityLookupUrl(st, entityName(st, r)),
  };
}
