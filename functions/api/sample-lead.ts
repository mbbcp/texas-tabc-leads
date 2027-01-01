// POST /api/sample-lead
// Free lead-magnet capture: validates the request, stores it in Supabase
// public.sample_leads when the service role key is configured, and emails the
// requester a redacted statewide summary plus the permit-code cheat sheet
// via Resend. Only public redacted data (dist/data/states-summary.json) is used.
import type { Env as BaseEnv } from "../_lib/shared";
import { STATES as STATE_META } from "../../scripts/lib/states-meta.mjs";
import { readAttribution, attributionLine, ATTRIBUTION_FIELDS } from "../_lib/attribution";

interface Env extends BaseEnv {
  LEAD_NOTIFY_EMAIL?: string;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

const BRAND = "Liquor Permit Leads";

const STATES: Record<string, { slug: string; name: string; feedKind: "pending" | "newly-issued" | "mixed" }> = {
  TX: { slug: "texas", name: "Texas", feedKind: "pending" },
  CA: { slug: "california", name: "California", feedKind: "pending" },
  NY: { slug: "new-york", name: "New York", feedKind: "pending" },
  VA: { slug: "virginia", name: "Virginia", feedKind: "pending" },
  PA: { slug: "pennsylvania", name: "Pennsylvania", feedKind: "pending" },
  CT: { slug: "connecticut", name: "Connecticut", feedKind: "pending" },
  IN: { slug: "indiana", name: "Indiana", feedKind: "pending" },
  WA: { slug: "washington", name: "Washington", feedKind: "pending" },
  CO: { slug: "colorado", name: "Colorado", feedKind: "newly-issued" },
  MO: { slug: "missouri", name: "Missouri", feedKind: "newly-issued" },
  FL: { slug: "florida", name: "Florida", feedKind: "newly-issued" },
  OH: { slug: "ohio", name: "Ohio", feedKind: "pending" },
  NC: { slug: "north-carolina", name: "North Carolina", feedKind: "pending" },
  AZ: { slug: "arizona", name: "Arizona", feedKind: "mixed" },
  IL: { slug: "illinois", name: "Illinois", feedKind: "mixed" },
  MI: { slug: "michigan", name: "Michigan", feedKind: "mixed" },
  TN: { slug: "tennessee", name: "Tennessee", feedKind: "newly-issued" },
  NJ: { slug: "new-jersey", name: "New Jersey", feedKind: "newly-issued" },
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
const VENDORS = new Set(["pos", "insurance", "distributor", "kitchen", "merchant", "other"]);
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

const sampleKey = (r: any) => [r.name, r.permitType, r.city, r.area, r.status, r.date].join("|");
const fmtCount = (n: number) => Number(n).toLocaleString("en-US");

function metroDefinition(state: string, metro: string): { name: string; areas: string[] } | null {
  const def: any = STATE_META.find((x: any) => x.code === state);
  return def?.metros?.find((m: any) => m.slug === metro) || null;
}

function isInStateSample(r: any, state: string): boolean {
  const city = String(r?.city || "").trim();
  const area = String(r?.area || "").trim();
  const unknown = /^(unknown.*|not listed|out[ -]of[ -]state.*|no premises.*|na|tbd|–|-)?$/i;
  if ([city, area].some((v) => /out[ -]of[ -]state|not listed/i.test(v))) return false;
  // Older summaries recorded these Connecticut permit locations as if they were in state.
  if (state === "CT" && ["austin", "penacook"].includes(city.toLowerCase())) return false;
  return city ? !unknown.test(city) : !unknown.test(area);
}

function statewideSampleRows(d: any, state: string, origin: string): { rows: any[]; shownLocal: number } {
  const base: any[] = (d?.samples || []).slice(0, 5);
  if (!origin) return { rows: base, shownLocal: 0 };
  const metro: any = d?.metros?.[origin];
  if (!metro) return { rows: base, shownLocal: 0 };
  const areas = new Set((metroDefinition(state, origin)?.areas || []).map((a) => String(a).toLowerCase()));
  const localKeys = new Set((metro.samples || []).map(sampleKey));
  const isLocal = (r: any) => localKeys.has(sampleKey(r)) || areas.has(String(r.area || "").toLowerCase());

  const seen = new Set<string>();
  const local: any[] = [];
  const rest: any[] = [];
  const pool = [
    ...(d?.samples || []),
    ...(metro.samples || []),
    ...Object.values(d?.metros || {}).flatMap((m: any) => m?.samples || []),
  ];
  for (const r of [...(metro.samples || []), ...pool]) {
    const k = sampleKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    if (isLocal(r)) local.push(r);
  }
  const restSeen = new Set(local.map(sampleKey));
  for (const r of pool) {
    const k = sampleKey(r);
    if (restSeen.has(k)) continue;
    restSeen.add(k);
    if (!isLocal(r)) rest.push(r);
  }
  // Keep metro-first rows, then prefer real in-state towns for the remaining rows.
  const preferredRest = rest.filter((r) => isInStateSample(r, state));
  const fallbackRest = rest.filter((r) => !isInStateSample(r, state));
  rest.splice(0, rest.length, ...preferredRest, ...fallbackRest);

  const limit = 5;
  const total = Math.min(limit, local.length + rest.length);
  // Show the origin metro first, while leaving room for the rest of the state.
  const reserved = Math.min(2, rest.length);
  const localCount = Math.min(local.length, total - reserved);
  const rows = [...local.slice(0, localCount), ...rest.slice(0, total - localCount)];
  return { rows, shownLocal: localCount };
}

function originLine(d: any, state: string, origin: string, shownLocal: number): string {
  const metro = d?.metros?.[origin];
  if (!metro || !Number.isFinite(Number(d?.count)) || d?.count == null || metro.count == null) return "";
  const total = Number(d.count);
  const local = Number(metro.count);
  if (!Number.isFinite(total) || !Number.isFinite(local)) return "";
  const name = metro.name || metroDefinition(state, origin)?.name || METROS[state][origin];
  const st = STATES[state].name;
  const rest = Math.max(0, total - local);
  if (local === 0) {
    return "No leads in " + esc(name) + " in this refresh. This sample covers " + esc(st) + " statewide: " + fmtCount(total) + " leads, all included in the " + esc(st) + " plan.";
  }
  if (rest === 0) {
    return fmtCount(local) + " in " + esc(name) + (shownLocal ? " shown first" : "") + ", and all current " + esc(st) + " leads are included in the " + esc(st) + " plan.";
  }
  return fmtCount(local) + " in " + esc(name) + (shownLocal ? " shown first" : "") + ", plus " + fmtCount(rest) + " more across " + esc(st) + ", all included in the " + esc(st) + " plan.";
}

function nationalIntro(n: any): string {
  const configured = STATE_META as any[];
  const names = (kind: string) => {
    const list = configured.filter((s) => s.feedKind === kind).map((s) => String(s.name));
    return list.length < 2 ? (list[0] || "") : list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
  };
  const pendingStates = configured.filter((s) => s.feedKind === "pending" || s.feedKind === "mixed").length;
  let html = "<p>Coverage across <strong>" + configured.length + "</strong> states: <strong>" + esc(n?.pendingTotal ?? "–") + "</strong> pending applications";
  if (pendingStates) html += " across " + pendingStates + (pendingStates === 1 ? " state" : " states");
  html += ", plus <strong>" + esc(n?.newlyIssuedTotal ?? "–") + "</strong> newly issued licenses.</p><ul>";
  const pending = names("pending"), issued = names("newly-issued"), mixed = names("mixed");
  if (pending) html += "<li><strong>Pending applications:</strong> " + esc(pending) + "</li>";
  if (issued) html += "<li><strong>Newly issued licenses:</strong> " + esc(issued) + " (newly issued, not pending applications)</li>";
  if (mixed) html += "<li><strong>Mixed feed: pending subset plus newly issued licenses, labeled by status:</strong> " + esc(mixed) + "</li>";
  return html + "</ul>";
}

function summaryHtml(summary: any, state: string, origin: string, site: string): string {
  if (state === "ALL") {
    const n = summary?.national;
    const rows = Object.entries(STATES).map(([code, s]) => {
      const d = summary?.states?.[code];
      return "<tr><td>" + esc(s.name) + "</td><td>" + (s.feedKind === "newly-issued" ? "Newly issued" : s.feedKind === "mixed" ? "Pending interim + newly issued" : "Pending") + "</td><td>" + esc(d?.count ?? "–") + "</td></tr>";
    }).join("");
    return nationalIntro(n) +
      '<table cellpadding="6" style="border-collapse:collapse" border="1"><tr><th>State</th><th>Feed</th><th>Records</th></tr>' + rows + "</table>";
  }
  const st = STATES[state];
  const d = summary?.states?.[state];
  const scope = st.name + " statewide";
  const count = d?.count;
  const types: any[] = d?.permitTypes || [];
  const { rows: samples, shownLocal } = statewideSampleRows(d, state, origin);
  const noun = st.feedKind === "newly-issued" ? "newly issued licenses" : st.feedKind === "mixed" ? "pending interim permits and newly issued licenses" : "pending applications";
  let html = "<p><strong>" + esc(scope) + ":</strong> " + esc(count ?? "–") + " " + noun + " in the latest refresh" + (st.feedKind === "newly-issued" ? " (newly issued, not pending applications)" : st.feedKind === "mixed" ? " (mixed feed: pending subset plus newly issued licenses, labeled by status)" : "") + ".</p>";
  if (origin) {
    const line = originLine(d, state, origin, shownLocal);
    if (line) html += "<p><strong>" + line + "</strong></p>";
  }
  if (types.length) {
    html += "<h3>Top permit types</h3><ul>" + types.slice(0, 6).map((t) => "<li>" + esc(t.type) + ": " + esc(t.count) + "</li>").join("") + "</ul>";
  }
  if (samples.length) {
    html += "<h3>Redacted sample rows</h3><table cellpadding=\"6\" style=\"border-collapse:collapse\" border=\"1\"><tr><th>Business (masked)</th><th>Permit type</th><th>Town / city</th><th>Status</th></tr>" +
      samples.slice(0, 5).map((r) => "<tr><td>" + esc(r.name) + "</td><td>" + esc(r.permitType) + "</td><td>" + esc(r.city || r.area || "–") + "</td><td>" + esc(r.status) + "</td></tr>").join("") + "</table>";
  }
  html += '<p>See the live page: <a href="' + site + "/states/" + st.slug + '/">' + esc(scope) + " leads</a></p>";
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
  // Origin only controls sort order and the email note. Every sample is statewide.
  // Older cached forms may still send "metro"; treat it as an origin, never a filter.
  const originRaw = (str(body.origin, 60) || str(body.metro, 60)).toLowerCase();
  const origin = state !== "ALL" && METROS[state] && Object.prototype.hasOwnProperty.call(METROS[state], originRaw) ? originRaw : "";
  const metro = origin || "statewide";
  const vendorRaw = str(body.vendor_type, 40).toLowerCase();
  const vendor = vendorRaw && VENDORS.has(vendorRaw) ? vendorRaw : vendorRaw ? "other" : null;
  const source = str(body.source_page, 200) || null;
  const plan = str(body.plan, 20) || null;

  const attribution = readAttribution(body);
  let stored = false;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const supabaseUrl = env.SUPABASE_URL;
      const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
      const base = { email, state, metro, vendor_type: vendor, source_page: plan ? (source || "") + " [plan:" + plan + "]" : source };
      const insert = (record: Record<string, unknown>) => fetch(supabaseUrl.replace(/\/$/, "") + "/rest/v1/sample_leads", {
        method: "POST",
        headers: { apikey: supabaseKey, Authorization: "Bearer " + supabaseKey, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(record),
      });
      let res = await insert({ ...base, ...attribution });
      let error = res.ok ? "" : await res.text();
      // Preserve the request during a rollout or rollback if the attribution migration is absent.
      if (!res.ok && (error.includes("PGRST204") || error.includes("42703")) &&
          [...ATTRIBUTION_FIELDS, "channel"].some((k) => error.includes(k))) {
        console.error("sample_leads attribution columns missing; storing request without attribution", res.status);
        res = await insert(base);
        error = res.ok ? "" : await res.text();
      }
      stored = res.ok;
      if (!res.ok) console.error("sample_leads insert failed", res.status, error.slice(0, 200));
    } catch (e: any) {
      console.error("sample_leads insert error", e?.message || e);
    }
  }

  let emailed = false;
  if (env.RESEND_API_KEY) {
    try {
      const site = (env.SITE_URL || new URL(request.url).origin).replace(/\/$/, "");
      const summary = await loadSummary(env, request);
      const place = state === "ALL" ? "all " + STATE_META.length + " states" : STATES[state].name + " statewide";
      const notify = env.LEAD_NOTIFY_EMAIL || "breezelichen87@mail.grokbot.com";
      const content = "<h2>Your free " + esc(place) + " sample list from " + BRAND + "</h2>" +
        summaryHtml(summary, state, origin, site) + decoderHtml(state) +
        "<p>Free sample lists are clean, deduplicated, and redacted, with license types shown in plain English. Subscribers receive every row with full business names, street addresses, and available contact details, delivered by email — Single State weekly Mondays, National daily only with new names. " +
        '<a href="' + site + '/pricing/">See plans</a>.</p><p>— ' + BRAND + "</p>";
      const wrap = (c: string) => '<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">' + c + "</div>";
      const payload: Record<string, unknown> = {
        from: env.DELIVERY_FROM_EMAIL || BRAND + " <onboarding@resend.dev>",
        to: [email],
        subject: "Your free " + place + " sample list",
        html: wrap(content),
      };
      const send = (body: Record<string, unknown>) => fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      try {
        const res = await send(payload);
        emailed = res.ok;
        if (!res.ok) console.error("Resend sample email failed", res.status, (await res.text()).slice(0, 200));
      } catch (e: any) {
        console.error("Resend sample email error", e?.message || e);
      }
      // The internal copy is separate so visitor source details never appear in the prospect's email.
      if (notify && notify.toLowerCase() !== email) {
        try {
          const internal = "<p><strong>New sample request</strong><br>Email: " + esc(email) + "<br>Coverage: " + esc(place) +
            (origin ? " (" + esc(origin) + " first)" : "") + "<br>Request page: " + esc(source || "not recorded") +
            "<br>Source: " + esc(attributionLine(attribution)) + "<br>Stored: " + (stored ? "yes" : "no") +
            "<br>Sample email sent: " + (emailed ? "yes" : "no") + "</p><hr>" + content;
          const res = await send({
            from: payload.from,
            to: [notify],
            subject: "New free sample request: " + place + " (" + (attribution.channel || "source not recorded") + ")",
            html: wrap(internal),
          });
          if (!res.ok) console.error("Resend internal sample notification failed", res.status, (await res.text()).slice(0, 200));
        } catch (e: any) {
          console.error("Resend internal sample notification error", e?.message || e);
        }
      }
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

export const onRequestGet: PagesFunction<Env> = async () => json({ error: "POST a JSON body with email and state." }, 405);
