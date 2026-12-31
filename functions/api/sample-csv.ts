// GET /api/sample-csv?state=TX|CA|...|ALL[&enriched=1]
// Every sample carries the Est. Project Budget band columns (estimated
// planning band from venue/permit type, not a disclosed budget — same
// deterministic model as the enriched subscriber file).
// enriched=1 adds the Contact Enrichment columns populated on EVERY row with
// illustrative example contacts (fictional names, 555 numbers, example.com
// emails) showing the format; real enriched files carry researched contacts.
// Free, REDACTED sample CSV download built only from the public redacted summary
// (dist/data/states-summary.json): masked business names, no street addresses, ZIPs,
// phones, or record IDs. Includes the same three one-click lookup columns as the
// subscriber CSVs. Because sample rows are masked, the lookup links search by
// city + state (and open the state entity registry search) rather than by business name.
import type { Env as BaseEnv } from "../_lib/shared";
import { lookupUrls } from "../../scripts/lib/lookup-urls.mjs";
import { STATES } from "../../scripts/lib/states-meta.mjs";
import { budgetForPermit } from "../../scripts/lib/budget.mjs";
import { normalizeVendor, selectSampleRows } from "../../scripts/lib/sample-filter.mjs";

interface Env extends BaseEnv {
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

const STATE_ORDER = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH", "NC", "AZ", "IL", "MI", "TN", "NJ"];
const STATE_NAMES: Record<string, string> = {
  TX: "Texas", CA: "California", NY: "New York", VA: "Virginia", PA: "Pennsylvania",
  CT: "Connecticut", IN: "Indiana", WA: "Washington", CO: "Colorado", MO: "Missouri", FL: "Florida", OH: "Ohio", NC: "North Carolina", AZ: "Arizona", IL: "Illinois", MI: "Michigan", TN: "Tennessee", NJ: "New Jersey",
};


// Clean formatting: plain-English permit types (code kept), readable status/city labels.
const DECODERS = Object.fromEntries(STATES.map((x: any) => [x.code, new Map((x.decoder || []).map(([c, n]: any[]) => [String(c).toLowerCase(), n]))]));
const decodePermit = (code: string, type: unknown) => {
  const raw = String(type || "").trim();
  if (!raw) return "";
  return raw.split(/\s*\+\s*/).map((part) => {
    const hit = DECODERS[code]?.get(part.toLowerCase());
    return hit && hit !== part && !hit.includes("(" + part + ")") ? hit + " (" + part + ")" : (hit || part);
  }).join(" + ");
};
const cleanLabel = (v: unknown) => {
  let t = String(v || "").trim().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ");
  if (t && t === t.toUpperCase() && /[A-Z]{3,}/.test(t)) t = t.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return t;
};

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const state = (url.searchParams.get("state") || "ALL").toUpperCase();
  if (state !== "ALL" && !STATE_ORDER.includes(state)) {
    return new Response("Unknown state. Use one of: " + STATE_ORDER.join(", ") + ", ALL.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const metroRaw = (url.searchParams.get("metro") || "statewide").toLowerCase();
  const vendor = normalizeVendor(url.searchParams.get("vendor") || url.searchParams.get("vendor_type") || "");
  const assetUrl = new URL("/data/states-summary.json", request.url);
  const res = env.ASSETS ? await env.ASSETS.fetch(new Request(assetUrl.toString())) : await fetch(assetUrl.toString());
  if (!res.ok) return new Response("Sample data unavailable.", { status: 503 });
  const summary: any = await res.json();

  const enriched = ["1", "true", "yes"].includes((url.searchParams.get("enriched") || "").toLowerCase());
  const ENRICHMENT_HEADER = ["Best Contact", "Contact Role", "Contact Phone", "Contact Email", "Contact Confidence", "Contact Evidence"];
  const cohortOf = (date: unknown) => {
    const d = String(date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return "Earlier in Window";
    const age = Math.floor((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(d)) / 864e5);
    return age <= 0 ? "New Today" : age <= 7 ? "New This Week" : age <= 30 ? "New This Month" : "Earlier in Window";
  };
  const BUDGET_HEADER = ["Est. Project Budget", "Budget Basis", "Budget Confidence"];
  const header = ["State", "Date", "First Seen", "New Cohort", "Business (masked)", "Permit Type", "City", "County / Area", "Status", "Street Address",
    "google_search_url", "google_maps_url", "entity_lookup_url", ...BUDGET_HEADER, ...(enriched ? ENRICHMENT_HEADER : [])];
  const lines = [header.map(cell).join(",")];
  // Illustrative example contacts for the enriched sample: fictional people in
  // realistic format, varied by row (some phone-only, some email-only, as in
  // real files). Deterministic so the sample is stable between downloads.
  const EX_NAMES = ["Jane Doe", "John Smith", "Alex Rivera", "Maria Garcia", "David Kim", "Sarah Johnson", "Michael Brown", "Emily Davis", "James Wilson", "Lisa Anderson", "Robert Taylor", "Anna Martinez", "Chris Thompson", "Karen White", "Daniel Harris", "Laura Clark", "Kevin Lewis", "Megan Walker", "Brian Hall", "Rachel Young"];
  const EX_ROLES = ["Owner / managing member", "Owner-operator", "Director of food & beverage", "General manager", "Managing member", "President", "Operations director", "Owner", "Vice president of operations", "Franchise owner"];
  const EX_EVIDENCE = [
    "Example: Named as managing member in the state entity registry and on the license legal notice. Email verified deliverable.",
    "Example: Listed as owner in a local opening announcement; entity officer matches.",
    "Example: Named in the community-board / licensing questionnaire as the principal. Email verified deliverable.",
    "Example: Sole officer in the entity registry; quoted as owner in a neighborhood news post.",
    "Example: Identified as F&B director in a press release for the new venue. Email verified deliverable.",
    "Example: Officer in the entity registry and contact on the related health permit.",
    "Example: Named as applicant contact on the filing; role confirmed on the business website.",
    "Example: Listed as general manager in a hiring post for the venue. Email verified deliverable.",
  ];
  let exIdx = 0;
  const exampleContact = (): string[] => {
    const i = exIdx++;
    const name = EX_NAMES[i % EX_NAMES.length];
    const role = EX_ROLES[(i * 3 + 1) % EX_ROLES.length];
    const phone = "(555) 555-01" + String(i % 100).padStart(2, "0");
    const email = name.toLowerCase().replace(" ", ".") + "@venue.example.com";
    const confidence = i % 4 === 3 ? "Medium" : "High";
    const mode = i % 5;
    // Vary coverage like real files: mostly both, some phone-only / email-only.
    let evidence = EX_EVIDENCE[i % EX_EVIDENCE.length];
    if (mode === 2) evidence = evidence.replace(" Email verified deliverable.", "");
    return [name, role, mode === 3 ? "" : phone, mode === 2 ? "" : email, confidence, evidence];
  };
  const codes = state === "ALL" ? STATE_ORDER : [state];
  const fallbackStates: string[] = [];
  let filtered = false;
  for (const code of codes) {
    const d = summary?.states?.[code];
    const metro = metroRaw && metroRaw !== "statewide" && metroRaw !== "all" ? metroRaw : "statewide";
    if (metro !== "statewide" && state !== "ALL" && !d?.metros?.[metro]) {
      return new Response("Unknown metro for " + code + ".", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    const picked = selectSampleRows({ stateData: d, state: code, metro: state === "ALL" ? "statewide" : metro, vendor });
    const rows: any[] = picked.rows;
    if (picked.fallback) fallbackStates.push(code);
    else if (picked.filtered) filtered = true;
    const feedKind = String((STATES.find((x: any) => x.code === code) as any)?.feedKind || "");
    for (const r of rows) {
      const look = lookupUrls(code, { city: r.city || r.area || "" }, { redacted: true });
      const permitLabel = decodePermit(code, r.permitType);
      const budget = budgetForPermit({ permitName: permitLabel, permitType: r.permitType, status: r.status, feedKind });
      lines.push([
        STATE_NAMES[code] + " (" + code + ")", String(r.date || "").slice(0, 10), String(r.date || "").slice(0, 10), cohortOf(r.date), r.name || "", permitLabel, cleanLabel(r.city), cleanLabel(r.area), cleanLabel(r.status),
        "Subscribers only", look.google_search_url, look.google_maps_url, look.entity_lookup_url,
        budget.estProjectBudget, budget.budgetBasis, budget.budgetConfidence,
        ...(enriched ? exampleContact() : []),
      ].map(cell).join(","));
    }
  }
  const tag = state === "ALL" ? "all-states" : state.toLowerCase();
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="liquor-permit-leads-' + (enriched ? "enriched-" : "") + 'sample-' + tag + '.csv"',
      "Cache-Control": "public, max-age=300",
      "X-Robots-Tag": "noindex",
      "X-Sample-Filter": fallbackStates.length ? "fallback-state" : filtered ? "filtered" : "unfiltered",
      "X-Sample-Fallback-States": fallbackStates.join(","),
    },
  });
};
