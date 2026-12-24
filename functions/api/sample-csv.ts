// GET /api/sample-csv?state=TX|CA|...|ALL[&enriched=1]
// enriched=1 adds the Contact Enrichment columns; top rows are clearly labeled
// fictional EXAMPLE rows showing the format, real masked rows leave them blank.
// Free, REDACTED sample CSV download built only from the public redacted summary
// (dist/data/states-summary.json): masked business names, no street addresses, ZIPs,
// phones, or record IDs. Includes the same three one-click lookup columns as the
// subscriber CSVs. Because sample rows are masked, the lookup links search by
// city + state (and open the state entity registry search) rather than by business name.
import type { Env as BaseEnv } from "../_lib/shared";
import { lookupUrls } from "../../scripts/lib/lookup-urls.mjs";

interface Env extends BaseEnv {
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

const STATE_ORDER = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH", "NC", "AZ"];
const STATE_NAMES: Record<string, string> = {
  TX: "Texas", CA: "California", NY: "New York", VA: "Virginia", PA: "Pennsylvania",
  CT: "Connecticut", IN: "Indiana", WA: "Washington", CO: "Colorado", MO: "Missouri", FL: "Florida", OH: "Ohio", NC: "North Carolina", AZ: "Arizona",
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
  const assetUrl = new URL("/data/states-summary.json", request.url);
  const res = env.ASSETS ? await env.ASSETS.fetch(new Request(assetUrl.toString())) : await fetch(assetUrl.toString());
  if (!res.ok) return new Response("Sample data unavailable.", { status: 503 });
  const summary: any = await res.json();

  const enriched = ["1", "true", "yes"].includes((url.searchParams.get("enriched") || "").toLowerCase());
  const ENRICHMENT_HEADER = ["Best Contact", "Contact Role", "Contact Confidence", "Contact Evidence", "Suggested Channel", "Opener"];
  const header = ["State", "Date", "Business (masked)", "Permit Type", "City", "County / Area", "Status", "Street Address",
    "google_search_url", "google_maps_url", "entity_lookup_url", ...(enriched ? ENRICHMENT_HEADER : [])];
  const lines = [header.map(cell).join(",")];
  if (enriched) {
    // Illustrative format examples only: fictional venue and people, not real leads.
    const exState = state === "ALL" ? "Example (EX)" : STATE_NAMES[state] + " (" + state + ")";
    const examples = [
      ["", "EXAMPLE — fictional venue (illustrative)", "Mixed Beverage / Restaurant", "Example City", "Example County", "Pending application", "Subscribers only", "", "", "",
        "Example: Jane Doe (fictional)", "Example: Owner / managing member", "High",
        "Example: Named as managing member in the state entity registry and on the license legal notice",
        "Example: Walk-in to the premises, then email",
        "Example: Saw your permit filing — most new venues lock in vendors before opening; can I quote you this week?"],
      ["", "EXAMPLE — fictional venue (illustrative)", "Hotel / Mixed Beverage", "Example City", "Example County", "Pending application", "Subscribers only", "", "", "",
        "Example: John Smith (fictional)", "Example: Director of food & beverage", "Medium",
        "Example: Listed as F&B director in a local opening announcement; entity officer is a parent company",
        "Example: LinkedIn, then phone",
        "Example: Congrats on the new property — we help hotels set up beverage service before opening day."],
      ["", "EXAMPLE — fictional venue (illustrative)", "Retail / Package Store", "Example City", "Example County", "Newly issued license", "Subscribers only", "", "", "",
        "Example: Alex Rivera (fictional)", "Example: Owner-operator", "High",
        "Example: Sole officer in the entity registry; quoted as owner in a neighborhood news post",
        "Example: Email, then walk-in",
        "Example: Noticed your license just issued — happy to send pricing before you place first orders."],
    ];
    for (const ex of examples) lines.push([exState, ...ex].map(cell).join(","));
  }
  const codes = state === "ALL" ? STATE_ORDER : [state];
  for (const code of codes) {
    const d = summary?.states?.[code];
    const seen = new Set<string>();
    const rows: any[] = [];
    for (const r of [...(d?.samples || []), ...Object.values(d?.metros || {}).flatMap((m: any) => m?.samples || [])]) {
      const key = [r.name, r.permitType, r.city, r.area, r.status, r.date].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(r);
    }
    for (const r of rows) {
      const look = lookupUrls(code, { city: r.city || r.area || "" }, { redacted: true });
      lines.push([
        STATE_NAMES[code] + " (" + code + ")", r.date || "", r.name || "", r.permitType || "", r.city || "", r.area || "", r.status || "",
        "Subscribers only", look.google_search_url, look.google_maps_url, look.entity_lookup_url,
        ...(enriched ? ["", "", "", "", "", ""] : []),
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
    },
  });
};
