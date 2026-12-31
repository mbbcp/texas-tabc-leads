// POST /api/sample-lead
// Free lead-magnet capture: validates the request, stores it in Supabase
// public.sample_leads when the service role key is configured, and emails the
// requester a redacted state/metro summary plus the agency permit-code cheat sheet
// via Resend. Only public redacted data (dist/data/states-summary.json) is used.
import type { Env as BaseEnv } from "../_lib/shared";
import { normalizeVendor, selectSampleRows, VENDOR_LABELS, VENDOR_RULES } from "../../scripts/lib/sample-filter.mjs";

interface Env extends BaseEnv {
  LEAD_NOTIFY_EMAIL?: string;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

const BRAND = "Liquor Permit Leads";

const STATES: Record<string, { slug: string; name: string; acronym: string; agency: string; feedKind: "pending" | "newly-issued" | "mixed" }> = {
  TX: { slug: "texas", name: "Texas", acronym: "TABC", agency: "Texas Alcoholic Beverage Commission", feedKind: "pending" },
  CA: { slug: "california", name: "California", acronym: "CA ABC", agency: "California Department of Alcoholic Beverage Control", feedKind: "pending" },
  NY: { slug: "new-york", name: "New York", acronym: "NY SLA", agency: "New York State Liquor Authority", feedKind: "pending" },
  VA: { slug: "virginia", name: "Virginia", acronym: "Virginia ABC", agency: "Virginia Alcoholic Beverage Control Authority", feedKind: "pending" },
  PA: { slug: "pennsylvania", name: "Pennsylvania", acronym: "PLCB", agency: "Pennsylvania Liquor Control Board", feedKind: "pending" },
  CT: { slug: "connecticut", name: "Connecticut", acronym: "CT DCP", agency: "Connecticut Department of Consumer Protection, Liquor Control Division", feedKind: "pending" },
  IN: { slug: "indiana", name: "Indiana", acronym: "Indiana ATC", agency: "Indiana Alcohol and Tobacco Commission", feedKind: "pending" },
  WA: { slug: "washington", name: "Washington", acronym: "WSLCB", agency: "Washington State Liquor and Cannabis Board", feedKind: "pending" },
  CO: { slug: "colorado", name: "Colorado", acronym: "CO LED", agency: "Colorado Liquor Enforcement Division", feedKind: "newly-issued" },
  MO: { slug: "missouri", name: "Missouri", acronym: "MO ATC", agency: "Missouri Division of Alcohol and Tobacco Control", feedKind: "newly-issued" },
  FL: { slug: "florida", name: "Florida", acronym: "FL DBPR", agency: "Florida DBPR Division of Alcoholic Beverages and Tobacco", feedKind: "newly-issued" },
  OH: { slug: "ohio", name: "Ohio", acronym: "OH DOLC", agency: "Ohio Division of Liquor Control", feedKind: "pending" },
  NC: { slug: "north-carolina", name: "North Carolina", acronym: "NC ABC", agency: "North Carolina Alcoholic Beverage Control Commission", feedKind: "pending" },
  AZ: { slug: "arizona", name: "Arizona", acronym: "AZ DLLC", agency: "Arizona Department of Liquor Licenses and Control", feedKind: "mixed" },
  IL: { slug: "illinois", name: "Illinois", acronym: "Chicago BACP", agency: "City of Chicago BACP", feedKind: "mixed" },
  MI: { slug: "michigan", name: "Michigan", acronym: "MLCC", agency: "Michigan Liquor Control Commission", feedKind: "mixed" },
  TN: { slug: "tennessee", name: "Tennessee", acronym: "TABC", agency: "Tennessee Alcoholic Beverage Commission", feedKind: "newly-issued" },
  NJ: { slug: "new-jersey", name: "New Jersey", acronym: "NJ ABC", agency: "New Jersey Division of Alcoholic Beverage Control", feedKind: "newly-issued" },
};
const METROS: Record<string, Record<string, string>> = {
  TX: { houston: "Houston (Harris County)", dallas: "Dallas County", austin: "Austin (Travis County)", "san-antonio": "San Antonio (Bexar County)", "fort-worth": "Fort Worth (Tarrant County)", "el-paso": "El Paso County" },
  CA: { "los-angeles": "Los Angeles County", "san-diego": "San Diego County", "orange-county": "Orange County", "bay-area": "Bay Area" },
  NY: { manhattan: "Manhattan (New York County)", brooklyn: "Brooklyn (Kings County)", queens: "Queens County", "long-island": "Long Island (Nassau & Suffolk)" },
  VA: { "northern-virginia": "Northern Virginia", richmond: "Richmond", "virginia-beach": "Virginia Beach" },
  PA: { philadelphia: "Philadelphia County", pittsburgh: "Pittsburgh (Allegheny County)" },
  CT: { hartford: "Hartford", stamford: "Stamford" },
  IN: { indianapolis: "Indianapolis (Marion County)", "fort-wayne": "Fort Wayne (Allen County)" },
  WA: { seattle: "Seattle", "tacoma-spokane": "Tacoma and Spokane" },
  CO: { denver: "Denver", "colorado-springs": "Colorado Springs" },
  MO: { "kansas-city": "Kansas City area (Jackson County)", "st-louis": "St. Louis (City & County)" },
  FL: { miami: "Miami-Dade & Broward Counties", orlando: "Orlando (Orange County)", tampa: "Tampa Bay (Hillsborough & Pinellas)", jacksonville: "Jacksonville (Duval County)", "palm-beach": "Palm Beach County" },
  OH: { columbus: "Columbus (Franklin County)", cleveland: "Cleveland (Cuyahoga County)", cincinnati: "Cincinnati (Hamilton County)", akron: "Akron (Summit County)", toledo: "Toledo (Lucas County)", dayton: "Dayton (Montgomery County)" },
  NC: { charlotte: "Charlotte (Mecklenburg County)", raleigh: "Raleigh (Wake County)", triad: "Triad (Guilford & Forsyth Counties)" },
  AZ: { phoenix: "Phoenix (Maricopa County)", tucson: "Tucson (Pima County)" },
  IL: { chicago: "Chicago (Cook County)" },
  MI: { detroit: "Detroit metro (Wayne, Oakland & Macomb Counties)", "grand-rapids": "Grand Rapids (Kent County)", "ann-arbor": "Ann Arbor (Washtenaw County)" },
  TN: { nashville: "Nashville (Davidson County)", memphis: "Memphis (Shelby County)", knoxville: "Knoxville (Knox County)", chattanooga: "Chattanooga (Hamilton County)" },
  NJ: { newark: "Newark (Essex County)", "jersey-city": "Jersey City (Hudson County)", "new-brunswick": "New Brunswick (Middlesex County)", "jersey-shore": "Jersey Shore (Monmouth & Ocean Counties)" },
};
const VENDORS = new Set(["pos", "insurance", "distributor", "kitchen", "merchant", "construction", "other"]);
const STATE_NAMES: Record<string, string> = Object.fromEntries(Object.entries(STATES).flatMap(([c, s]) => [[c.toLowerCase(), c], [s.name.toLowerCase(), c], [s.slug, c]]));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const ct = request.headers.get("content-type") || "";
  try {
    if (ct.includes("application/json")) return (await request.json()) as Record<string, unknown>;
    if (ct.includes("form")) {
      const fd = await request.formData();
      const o: Record<string, unknown> = {};
      fd.forEach((v, k) => { o[k] = typeof v === "string" ? v : ""; });
      return o;
    }
    const text = await request.text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function loadSummary(env: Env, request: Request): Promise<any | null> {
  try {
    const url = new URL("/data/states-summary.json", request.url);
    const res = env.ASSETS ? await env.ASSETS.fetch(new Request(url.toString())) : await fetch(url.toString());
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function summaryHtml(summary: any, state: string, metro: string, site: string, vendor: string | null = null): string {
  if (state === "ALL") {
    const n = summary?.national;
    const rows = Object.entries(STATES).map(([code, s]) => {
      const d = summary?.states?.[code];
      return "<tr><td>" + esc(s.name) + "</td><td>" + esc(s.acronym) + "</td><td>" + (s.feedKind === "newly-issued" ? "Newly issued" : s.feedKind === "mixed" ? "Pending interim + newly issued" : "Pending") + "</td><td>" + esc(d?.count ?? "–") + "</td></tr>";
    }).join("");
    const vendorNote = vendor && vendor !== "other"
      ? "<p>You chose " + esc((VENDOR_LABELS as Record<string, string>)[vendor] || vendor) + ". The all-states email is a count by state, so it is not filtered by business type. Choose one state to get a filtered masked sample.</p>"
      : "";
    return vendorNote + "<p><strong>" + esc(n?.pendingTotal ?? "") + "</strong> pending applications across 8 states, plus <strong>" + esc(n?.newlyIssuedTotal ?? "") + "</strong> newly issued licenses in Colorado and Missouri.</p>" +
      '<table cellpadding="6" style="border-collapse:collapse" border="1"><tr><th>State</th><th>Agency</th><th>Feed</th><th>Records</th></tr>' + rows + "</table>";
  }
  const st = STATES[state];
  const d = summary?.states?.[state];
  const m = metro && metro !== "statewide" ? d?.metros?.[metro] : null;
  const scope = m ? METROS[state][metro] : st.name + " statewide";
  const count = m ? m.count : d?.count;
  const types: any[] = (m ? m.permitTypes : d?.permitTypes) || [];
  const baseline: any[] = (m ? m.samples : d?.samples) || [];
  const picked = selectSampleRows({ stateData: d, state, metro, vendor });
  const samples: any[] = vendor && vendor !== "other" ? (picked.fallback ? ((d?.samples) || []) : picked.rows) : baseline;
  const noun = st.feedKind === "newly-issued" ? "newly issued licenses" : st.feedKind === "mixed" ? "pending interim permits and newly issued licenses" : "pending applications";
  let html = "<p><strong>" + esc(scope) + ":</strong> " + esc(count ?? "–") + " " + noun + " in the latest " + esc(st.acronym) + " refresh" + (st.feedKind === "newly-issued" ? " (newly issued, not pending applications)" : st.feedKind === "mixed" ? " (mixed feed: pending subset plus newly issued licenses, labeled by status)" : "") + ".</p>";
  if (types.length) {
    html += "<h3>Top permit types</h3><ul>" + types.slice(0, 6).map((t) => "<li>" + esc(t.type) + ": " + esc(t.count) + "</li>").join("") + "</ul>";
  }
  if (vendor && vendor !== "other") {
    const label = (VENDOR_LABELS as Record<string, string>)[vendor] || vendor;
    const rule = (VENDOR_RULES as Record<string, string>)[vendor] || "";
    if (picked.fallback) {
      html += "<p>The " + esc(label) + " filter left too few masked rows" + (m ? " in " + esc(scope) : "") + " (" + esc(picked.matched) + "). This email uses the statewide " + esc(st.name) + " sample instead.</p>";
    } else {
      html += "<p>This sample is filtered for " + esc(label) + ". " + esc(rule) + " Business names stay masked.</p>";
    }
  }
  if (samples.length) {
    html += "<h3>Redacted sample rows</h3><table cellpadding=\"6\" style=\"border-collapse:collapse\" border=\"1\"><tr><th>Business (masked)</th><th>Permit type</th><th>City</th><th>Status</th></tr>" +
      samples.slice(0, vendor && vendor !== "other" && !picked.fallback ? 12 : 5).map((r) => "<tr><td>" + esc(r.name) + "</td><td>" + esc(r.permitType) + "</td><td>" + esc(r.city || r.area) + "</td><td>" + esc(r.status) + "</td></tr>").join("") + "</table>";
  }
  html += '<p>See the live page: <a href="' + site + "/states/" + st.slug + "/" + (m ? metro + "/" : "") + '">' + esc(scope) + " leads</a></p>";
  return html;
}

function decoderHtml(state: string): string {
  const codes: Record<string, [string, string][]> = {
    TX: [["MB", "Mixed Beverage Permit (bars/restaurants serving liquor)"], ["BG", "Wine and Malt Beverage Retailer's Permit"], ["BQ", "Wine and Malt Beverage Off-Premise Permit"], ["FB", "Food and Beverage Certificate"], ["P", "Package Store Permit"]],
    CA: [["Type 41", "On-Sale Beer and Wine, Eating Place"], ["Type 47", "On-Sale General, Eating Place"], ["Type 48", "On-Sale General, Public Premises (bars)"], ["Type 20", "Off-Sale Beer and Wine"], ["Type 21", "Off-Sale General (liquor stores)"]],
    NY: [["OP", "On-Premises Liquor License (restaurants, bars, hotels)"], ["RW", "Retail Wine License"], ["Grocery", "Grocery store beer licenses"], ["L", "Liquor/package store"]],
    VA: [["Restaurant", "Retail Restaurant or Caterer"], ["Specialty", "Retail Specialty Establishment"], ["Marketplace", "Retail Marketplace"], ["Hotel", "Retail Hotel"]],
    PA: [["R", "Restaurant Liquor License"], ["H", "Hotel Liquor License"], ["E", "Eating Place Retail Dispenser (beer)"], ["D", "Distributor (malt beverages)"]],
    CT: [["LIR", "Restaurant Permit"], ["LCA", "Cafe Permit"], ["LGB", "Grocery Store Beer Permit"], ["LIP", "Package Store Permit"]],
    IN: [["210", "Three-way restaurant permit (beer, wine, liquor)"], ["BWR", "Beer & Wine Retailer – Restaurant"], ["Grocery", "Beer & Wine Dealer – Grocery Store"]],
    WA: [["Spirits/BR/WN Rest", "Full-service restaurant lounge"], ["Beer/Wine Rest", "Beer/wine restaurant"], ["Grocery", "Grocery store beer/wine"], ["Spirits Retailer", "Spirits retail store"]],
    CO: [["H&R", "Hotel and Restaurant License"], ["Tavern", "Tavern License"], ["FMB & Wine", "Fermented Malt Beverage and Wine"], ["Retail Liquor Store", "Liquor store"]],
    MO: [["By Drink", "Retail by the Drink"], ["Sunday", "Sunday by the Drink"], ["Original Package", "Packaged liquor store"], ["Caterer", "Caterer – Retail by the Drink"]],
  };
  const list = state === "ALL" ? Object.entries(codes).flatMap(([s, arr]) => arr.slice(0, 2).map(([c, n]) => [s + " " + c, n] as [string, string])) : codes[state] || [];
  return "<h3>License types in plain English</h3><ul>" + list.map(([c, n]) => "<li><strong>" + esc(c) + "</strong>: " + esc(n) + "</li>").join("") + "</ul>";
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await readBody(request);
  if (!body) return json({ error: "Invalid request body" }, 400);

  // Honeypot: bots fill the hidden field. Pretend success without storing anything.
  if (str(body.company_website)) return json({ ok: true, message: "Thanks! Check your inbox for your free sample list." });

  const email = str(body.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: "Please enter a valid email address." }, 400);
  const stateRaw = str(body.state, 40);
  const state = stateRaw.toUpperCase() === "ALL" ? "ALL" : STATE_NAMES[stateRaw.toLowerCase()];
  if (!state) return json({ error: "Please choose a valid state." }, 400);
  let metro = str(body.metro, 60).toLowerCase() || "statewide";
  if (metro !== "statewide" && metro !== "all") {
    if (state === "ALL" || !METROS[state]?.[metro]) return json({ error: "Please choose a valid metro for that state." }, 400);
  } else metro = "statewide";
  const vendorRaw = str(body.vendor_type, 40).toLowerCase();
  const vendor = vendorRaw ? normalizeVendor(vendorRaw) : null;
  const source = str(body.source_page, 200) || null;
  const plan = str(body.plan, 20) || null;

  let stored = false;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const res = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/sample_leads", {
        method: "POST",
        headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ email, state, metro, vendor_type: vendor, source_page: plan ? (source || "") + " [plan:" + plan + "]" : source }),
      });
      stored = res.ok;
      if (!res.ok) console.error("sample_leads insert failed", res.status, (await res.text()).slice(0, 200));
    } catch (e: any) {
      console.error("sample_leads insert error", e?.message || e);
    }
  }

  let emailed = false;
  if (env.RESEND_API_KEY) {
    try {
      const site = (env.SITE_URL || new URL(request.url).origin).replace(/\/$/, "");
      const summary = await loadSummary(env, request);
      const place = state === "ALL" ? "all 18 states" : metro !== "statewide" ? METROS[state][metro] : STATES[state].name;
      const notify = env.LEAD_NOTIFY_EMAIL || "breezelichen87@mail.grokbot.com";
      const html = '<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5"><h2>Your free ' + esc(place) + " sample list from " + BRAND + "</h2>" +
        summaryHtml(summary, state, metro, site, vendor) + decoderHtml(state) +
        "<p>Free sample lists are clean, deduplicated, and redacted, with license types shown in plain English. Subscribers receive every row with full business names, street addresses, and available contact details, delivered by email — Single State weekly Mondays, National daily only with new names. " +
        '<a href="' + site + '/pricing/">See plans</a>.</p><p>— ' + BRAND + "</p></div>";
      const payload: Record<string, unknown> = {
        from: env.DELIVERY_FROM_EMAIL || BRAND + " <onboarding@resend.dev>",
        to: [email],
        subject: "Your free " + place + " sample list",
        html,
      };
      if (notify && notify.toLowerCase() !== email) payload.bcc = [notify];
      const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      emailed = res.ok;
      if (!res.ok) console.error("Resend sample email failed", res.status, (await res.text()).slice(0, 200));
    } catch (e: any) {
      console.error("Resend sample email error", e?.message || e);
    }
  }

  return json({
    ok: true,
    stored,
    emailed,
    message: emailed ? "Thanks! Check your inbox for your free sample list." : "Thanks! Your request was received. We'll email your free sample list shortly.",
  });
};

export const onRequestGet: PagesFunction<Env> = async () => json({ error: "POST a JSON body with email, state, and metro." }, 405);
