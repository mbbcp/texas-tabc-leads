import { LOOKUP_COLUMNS, lookupUrls } from "../../scripts/lib/lookup-urls.mjs";

// Shared helpers for Cloudflare Pages Functions (Workers runtime, Web Crypto + fetch only).
// The paid CSV is generated here on the server and only ever sent by email to active subscribers.

export interface Env {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_API_URL?: string;
  STRIPE_API_BASE?: string;
  DELIVERY_FROM_EMAIL?: string;
  SITE_URL?: string;
}

export const BRAND = "Liquor Permit Leads";
const SOURCE_URL = "https://data.texas.gov/resource/mxm5-tdpj.json";

export const METRO_COUNTIES: Record<string, string> = {
  houston: "Harris",
  dallas: "Dallas",
  austin: "Travis",
  "san-antonio": "Bexar",
  "fort-worth": "Tarrant",
};
export const METRO_LABELS: Record<string, string> = {
  houston: "Houston (Harris County)",
  dallas: "Dallas County",
  austin: "Austin (Travis County)",
  "san-antonio": "San Antonio (Bexar County)",
  "fort-worth": "Fort Worth (Tarrant County)",
  statewide: "Texas",
};

const LICENSE_TYPES: Record<string, string> = {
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

type Row = Record<string, string | undefined>;

/** Map free text such as "San Antonio (Bexar County)" or "houston" to a metro slug. */
export function normalizeMetro(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.toLowerCase();
  if (s.includes("statewide") || s.includes("all texas")) return "statewide";
  if (s.includes("houston") || s.includes("harris")) return "houston";
  if (s.includes("fort worth") || s.includes("fort-worth") || s.includes("fortworth") || s.includes("tarrant")) return "fort-worth";
  if (s.includes("san antonio") || s.includes("san-antonio") || s.includes("sanantonio") || s.includes("bexar")) return "san-antonio";
  if (s.includes("austin") || s.includes("travis")) return "austin";
  if (s.includes("dallas")) return "dallas";
  return null;
}

function countyOf(r: Row): string {
  if (r.county) return r.county.trim();
  if (r.state && r.state !== "TX") return "Out of state";
  return "Unknown";
}
const dateOnly = (v?: string) => (v ? String(v).slice(0, 10) : "");

export async function fetchPendingApplications(): Promise<Row[]> {
  const rows: Row[] = [];
  const page = 5000;
  for (let offset = 0; ; offset += page) {
    const res = await fetch(`${SOURCE_URL}?$limit=${page}&$offset=${offset}&$order=application_id`, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`TABC fetch failed: HTTP ${res.status}`);
    const batch = (await res.json()) as Row[];
    rows.push(...batch);
    if (batch.length < page) break;
  }
  if (!rows.length) throw new Error("TABC dataset returned 0 rows");
  return rows;
}

const PAID_COLUMNS: [string, string][] = [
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
  ...LOOKUP_COLUMNS,
];

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toPaidCsv(rows: Row[], metro: string): { csv: string; count: number } {
  let list = rows;
  if (metro !== "statewide" && METRO_COUNTIES[metro]) {
    const target = METRO_COUNTIES[metro].toLowerCase();
    list = rows.filter((r) => countyOf(r).toLowerCase() === target);
  }
  const sorted = [...list].sort((a, b) => {
    const da = dateOnly(a.submission_date || a.application_submission_date);
    const db = dateOnly(b.submission_date || b.application_submission_date);
    return db.localeCompare(da) || String(b.application_id).localeCompare(String(a.application_id));
  });
  const lines = [PAID_COLUMNS.map(([, h]) => csvCell(h)).join(",")];
  for (const r of sorted) {
    const rec: Record<string, unknown> = {
      ...r,
      license_name: LICENSE_TYPES[r.license_type || ""] || r.license_type || "",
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

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export async function sendCsvEmail(env: Env, opts: { to: string; metro: string; csv: string; count: number; kind: "welcome" | "daily" }) {
  const label = METRO_LABELS[opts.metro] || opts.metro;
  const today = new Date().toISOString().slice(0, 10);
  const subject = opts.kind === "welcome"
    ? `Welcome to ${BRAND}: your Standard ${label} pending liquor license leads`
    : `${BRAND} weekly digest (Standard): ${label} pending liquor license leads (${today})`;
  const intro = opts.kind === "welcome"
    ? `Thanks for subscribing to ${BRAND}. Attached is the latest list of pending Texas Alcoholic Beverage Commission (TABC) applications for ${label}.`
    : `Attached is today's refreshed list of pending TABC applications for ${label}.`;
  const html = `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">
<p>${escapeHtml(intro)}</p>
<p><strong>${opts.count}</strong> pending applications are included in the attached CSV, newest filings first.</p>
<p>Columns include application ID, license type and name, primary/subordinate flag, status, filing date, trade name, owner/legal entity, street address, city, county, and ZIP. Rows sharing a primary license ID belong to the same location.</p>
<p>Single State plans get a weekly digest every Monday; National gets a daily update only on days with new names. Change cadence anytime on your account page. To change coverage or cancel, just reply to this email.</p>
<p>— ${BRAND}</p></div>`;
  const from = env.DELIVERY_FROM_EMAIL || `${BRAND} <leads@example.com>`;
  const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [opts.to],
      subject,
      html,
      attachments: [{ filename: `liquor-permit-leads-${opts.metro === "statewide" ? "tx" : opts.metro}-standard-${today}.csv`, content: toBase64(opts.csv) }],
    }),
  });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok) throw new Error(`Resend error HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return (body as any).id as string | undefined;
}

// ---------- Supabase REST (service role; bypasses RLS) ----------
function sbHeaders(env: Env, extra: Record<string, string> = {}) {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY!,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

// Columns added by later migrations; stripped on retry until parent applies them.
const OPTIONAL_SUBSCRIBER_COLUMNS = ["enriched", "billing_interval", "library_access", "library_purchased_at"];
function stripOptionalColumns(body: Record<string, unknown>, errorText: string) {
  const rest = { ...body };
  let stripped = false;
  for (const col of OPTIONAL_SUBSCRIBER_COLUMNS) {
    if (col in rest && errorText.includes(col)) { delete rest[col]; stripped = true; }
  }
  return stripped ? rest : null;
}

export async function sbUpsertSubscriber(env: Env, sub: Record<string, unknown>) {
  const post = (body: Record<string, unknown>) => fetch(`${env.SUPABASE_URL}/rest/v1/subscribers?on_conflict=stripe_subscription_id`, {
    method: "POST",
    headers: sbHeaders(env, { Prefer: "resolution=merge-duplicates,return=representation" }),
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
  });
  let res = await post(sub);
  if (!res.ok) {
    const text = await res.text();
    const rest = stripOptionalColumns(sub, text);
    if (rest) res = await post(rest);
    else throw new Error(`Supabase upsert failed HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`Supabase upsert failed HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const rows = (await res.json()) as any[];
  return rows[0];
}

export async function sbUpdateBySubscription(env: Env, subscriptionId: string, patch: Record<string, unknown>) {
  const send = (body: Record<string, unknown>) => fetch(`${env.SUPABASE_URL}/rest/v1/subscribers?stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}`, {
    method: "PATCH",
    headers: sbHeaders(env, { Prefer: "return=representation" }),
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
  });
  let res = await send(patch);
  if (!res.ok) {
    const text = await res.text();
    const rest = stripOptionalColumns(patch, text);
    if (rest) res = await send(rest);
    else throw new Error(`Supabase update failed HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`Supabase update failed HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as any[];
}

/** Atomically claim the welcome send: sets welcome_sent_at only if still
 *  null. Returns true for exactly one caller, so duplicate/concurrent
 *  checkout events (completed + async_payment_succeeded) send one email. */
export async function sbClaimWelcome(env: Env, subscriptionId: string): Promise<boolean> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/subscribers?stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}&welcome_sent_at=is.null`, {
    method: "PATCH",
    headers: sbHeaders(env, { Prefer: "return=representation" }),
    body: JSON.stringify({ welcome_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  });
  if (!res.ok) return false;
  const rows = (await res.json().catch(() => [])) as any[];
  return Array.isArray(rows) && rows.length > 0;
}

export async function sbUpdateByCustomer(env: Env, customerId: string, patch: Record<string, unknown>) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/subscribers?stripe_customer_id=eq.${encodeURIComponent(customerId)}`, {
    method: "PATCH",
    headers: sbHeaders(env, { Prefer: "return=minimal" }),
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`Supabase update failed HTTP ${res.status}`);
}

export async function sbLogDelivery(env: Env, d: Record<string, unknown>) {
  await fetch(`${env.SUPABASE_URL}/rest/v1/deliveries`, {
    method: "POST",
    headers: sbHeaders(env, { Prefer: "return=minimal" }),
    body: JSON.stringify(d),
  }).catch(() => undefined);
}

// ---------- Stripe ----------
export async function stripeGet(env: Env, path: string) {
  const res = await fetch(`${env.STRIPE_API_BASE || "https://api.stripe.com/v1"}/${path}`, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } });
  if (!res.ok) throw new Error(`Stripe API HTTP ${res.status} for ${path}`);
  return (await res.json()) as any;
}

/** Verify a Stripe webhook signature (v1, HMAC-SHA256) with a timestamp tolerance. */
export async function verifyStripeSignature(payload: string, header: string | null, secret: string, toleranceSec = 300): Promise<boolean> {
  if (!header) return false;
  let t = "";
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=");
    if (k === "t") t = v;
    if (k === "v1" && v) v1.push(v);
  }
  if (!t || !v1.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return v1.some((v) => timingSafeEqual(v, hex));
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

export function mapStripeStatus(stripeStatus: string): string {
  if (stripeStatus === "active" || stripeStatus === "trialing") return "active";
  if (stripeStatus === "past_due" || stripeStatus === "unpaid" || stripeStatus === "incomplete") return "past_due";
  if (stripeStatus === "canceled" || stripeStatus === "incomplete_expired") return "canceled";
  return stripeStatus;
}


export const NATIONAL_PRICE_ID = "price_1UpvGyELQRSdKeB6onzKstdG"; // legacy National monthly $199
export const STATE_PRICE_ID = "price_1UpvGVELQRSdKeB6kgKeBvRx"; // legacy Single State monthly $99

export type PlanKind = "state" | "national";
export type BillingInterval = "monthly" | "annual";

/** Every live plan price: monthly = last + current month;
 *  annual (paid upfront) = last year + next year. Legacy monthly prices
 *  are treated as monthly. */
export const PLAN_PRICES: Record<string, { plan: PlanKind; billing: BillingInterval; state?: string }> = {
  price_1Uq4mrELQRSdKeB62UNpnhj8: { plan: "state", billing: "monthly" }, // $119/mo
  price_1Uq4muELQRSdKeB6IU9eVmGM: { plan: "state", billing: "annual" }, // $1,188/yr
  price_1Uq4msELQRSdKeB65t8X4XyX: { plan: "national", billing: "monthly" }, // $399/mo
  price_1Uq4muELQRSdKeB64ucQoqf7: { plan: "national", billing: "annual" }, // $2,388/yr
  price_1Uq5GkELQRSdKeB6pn2TswBD: { plan: "state", billing: "monthly" }, // CA $239/mo
  price_1Uq5GjELQRSdKeB6bSYUAYF0: { plan: "state", billing: "annual" }, // CA $2388/yr
  price_1Uq5GoELQRSdKeB6oMl6qro3: { plan: "state", billing: "monthly" }, // NY $179/mo
  price_1Uq5GnELQRSdKeB6igJLtg3B: { plan: "state", billing: "annual" }, // NY $1788/yr
  price_1Uq5GsELQRSdKeB6svjxdbIv: { plan: "state", billing: "monthly" }, // VA/OH/FL $149/mo
  price_1Uq5GsELQRSdKeB6M7d9enc6: { plan: "state", billing: "annual" }, // VA/OH/FL $1428/yr
  price_1Uq5GxELQRSdKeB6V0vG6wzI: { plan: "state", billing: "monthly" }, // TX/PA $119/mo
  price_1Uq5GxELQRSdKeB6Jl69vh8n: { plan: "state", billing: "annual" }, // TX/PA $1188/yr
  price_1Uq5H3ELQRSdKeB6170kkHi2: { plan: "state", billing: "monthly" }, // CO/CT/NC/AZ/MI/IN/MO/TN $79/mo
  price_1Uq5H2ELQRSdKeB6BQu4W0Go: { plan: "state", billing: "annual" }, // CO/CT/NC/AZ/MI/IN/MO/TN $828/yr
  price_1Uq5H8ELQRSdKeB65OjGbOjO: { plan: "state", billing: "monthly" }, // WA/NJ/IL $49/mo
  price_1Uq5H7ELQRSdKeB6GomqlSnJ: { plan: "state", billing: "annual" }, // WA/NJ/IL $468/yr
  // Per-state products (2026-12-24): each state its own product, 2 prices.
  price_1Uq5ZBELQRSdKeB65DnYs388: { plan: "state", billing: "annual", state: "CA" }, // CA $2388/yr
  price_1Uq5ZCELQRSdKeB6wclGVJpC: { plan: "state", billing: "monthly", state: "CA" }, // CA $239/mo
  price_1Uq5ZUELQRSdKeB6E6lSQdio: { plan: "state", billing: "annual", state: "NY" }, // NY $1788/yr
  price_1Uq5ZVELQRSdKeB6hhVWjjy9: { plan: "state", billing: "monthly", state: "NY" }, // NY $179/mo
  price_1Uq5ZbELQRSdKeB6uYc8Wuem: { plan: "state", billing: "annual", state: "VA" }, // VA $1428/yr
  price_1Uq5ZcELQRSdKeB6xRwPkV4d: { plan: "state", billing: "monthly", state: "VA" }, // VA $149/mo
  price_1Uq5ZhELQRSdKeB6FUpTwMQI: { plan: "state", billing: "annual", state: "OH" }, // OH $1428/yr
  price_1Uq5ZiELQRSdKeB642npjYF9: { plan: "state", billing: "monthly", state: "OH" }, // OH $149/mo
  price_1Uq5ZnELQRSdKeB6yBz05koK: { plan: "state", billing: "annual", state: "FL" }, // FL $1428/yr
  price_1Uq5ZpELQRSdKeB6wzHf78Zj: { plan: "state", billing: "monthly", state: "FL" }, // FL $149/mo
  price_1Uq5ZuELQRSdKeB62a4Q1W7I: { plan: "state", billing: "annual", state: "TX" }, // TX $1188/yr
  price_1Uq5ZwELQRSdKeB6Y3rHSHxy: { plan: "state", billing: "monthly", state: "TX" }, // TX $119/mo
  price_1Uq5a1ELQRSdKeB67NDhyM6Y: { plan: "state", billing: "annual", state: "PA" }, // PA $1188/yr
  price_1Uq5a3ELQRSdKeB6DR1z9SGu: { plan: "state", billing: "monthly", state: "PA" }, // PA $119/mo
  price_1Uq5a8ELQRSdKeB6Mkm2bj7K: { plan: "state", billing: "annual", state: "CO" }, // CO $828/yr
  price_1Uq5a9ELQRSdKeB6jdwHKy2F: { plan: "state", billing: "monthly", state: "CO" }, // CO $79/mo
  price_1Uq5aEELQRSdKeB6RNW8bGOI: { plan: "state", billing: "annual", state: "CT" }, // CT $828/yr
  price_1Uq5aFELQRSdKeB6vQGSxwBd: { plan: "state", billing: "monthly", state: "CT" }, // CT $79/mo
  price_1Uq5aKELQRSdKeB6EwRvn9mD: { plan: "state", billing: "annual", state: "NC" }, // NC $828/yr
  price_1Uq5aLELQRSdKeB6cVWhD0eC: { plan: "state", billing: "monthly", state: "NC" }, // NC $79/mo
  price_1Uq5aRELQRSdKeB6xlkrcIPy: { plan: "state", billing: "annual", state: "AZ" }, // AZ $828/yr
  price_1Uq5aSELQRSdKeB6Obkpl5D6: { plan: "state", billing: "monthly", state: "AZ" }, // AZ $79/mo
  price_1Uq5aXELQRSdKeB6WxOQzKz6: { plan: "state", billing: "annual", state: "MI" }, // MI $828/yr
  price_1Uq5aYELQRSdKeB6FaRJDuku: { plan: "state", billing: "monthly", state: "MI" }, // MI $79/mo
  price_1Uq5adELQRSdKeB6k9qgWYQc: { plan: "state", billing: "annual", state: "IN" }, // IN $828/yr
  price_1Uq5aeELQRSdKeB6t9IxTLsn: { plan: "state", billing: "monthly", state: "IN" }, // IN $79/mo
  price_1Uq5ajELQRSdKeB6BVAoNcdi: { plan: "state", billing: "annual", state: "MO" }, // MO $828/yr
  price_1Uq5akELQRSdKeB6OcIL2L3G: { plan: "state", billing: "monthly", state: "MO" }, // MO $79/mo
  price_1Uq5apELQRSdKeB6iZZACAUA: { plan: "state", billing: "annual", state: "TN" }, // TN $828/yr
  price_1Uq5aqELQRSdKeB6sleDq8EY: { plan: "state", billing: "monthly", state: "TN" }, // TN $79/mo
  price_1Uq5avELQRSdKeB6IHiJYVcZ: { plan: "state", billing: "annual", state: "WA" }, // WA $468/yr
  price_1Uq5axELQRSdKeB61lUjhMnL: { plan: "state", billing: "monthly", state: "WA" }, // WA $49/mo
  price_1Uq5b2ELQRSdKeB6kvOSukwS: { plan: "state", billing: "annual", state: "NJ" }, // NJ $468/yr
  price_1Uq5b3ELQRSdKeB6VPybZBRR: { plan: "state", billing: "monthly", state: "NJ" }, // NJ $49/mo
  price_1Uq5b9ELQRSdKeB6xob3dGZh: { plan: "state", billing: "annual", state: "IL" }, // IL $468/yr
  price_1Uq5bAELQRSdKeB60etSyEtt: { plan: "state", billing: "monthly", state: "IL" }, // IL $49/mo
  [STATE_PRICE_ID]: { plan: "state", billing: "monthly" },
  [NATIONAL_PRICE_ID]: { plan: "national", billing: "monthly" },
};
export const PLAN_AMOUNTS: Record<number, { plan: PlanKind; billing: BillingInterval }> = {
  11900: { plan: "state", billing: "monthly" },
  118800: { plan: "state", billing: "annual" },
  39900: { plan: "national", billing: "monthly" },
  238800: { plan: "national", billing: "annual" }, // CA state annual is also 238800; price ID/metadata win
  23900: { plan: "state", billing: "monthly" }, 17900: { plan: "state", billing: "monthly" },
  14900: { plan: "state", billing: "monthly" }, 7900: { plan: "state", billing: "monthly" },
  4900: { plan: "state", billing: "monthly" },
  19900: { plan: "national", billing: "monthly" }, 119400: { plan: "national", billing: "annual" },
  3999: { plan: "state", billing: "monthly" }, 3499: { plan: "state", billing: "monthly" }, 2999: { plan: "state", billing: "monthly" }, 2499: { plan: "state", billing: "monthly" }, 1999: { plan: "state", billing: "monthly" },
  178800: { plan: "state", billing: "annual" }, 142800: { plan: "state", billing: "annual" },
  82800: { plan: "state", billing: "annual" }, 46800: { plan: "state", billing: "annual" },
};

// One-time full-library (last year) add-on: full queue in first file,
// then back to last + current month.
export const LIBRARY_PRICE_IDS: string[] = ["price_1Uq4mxELQRSdKeB6UEGdPiSb", "price_1Uq4myELQRSdKeB6cK0T1eKN", "price_1Uq5GlELQRSdKeB6smkKgggM", "price_1Uq5GpELQRSdKeB6ORRhcQfW", "price_1Uq5GuELQRSdKeB6FYXEdbWB", "price_1Uq5GyELQRSdKeB6oxDS74FX", "price_1Uq5H4ELQRSdKeB6bCoQdVny", "price_1Uq5H9ELQRSdKeB6GepVVBkg", "price_1UqF1lELQRSdKeB6ZjXGXr8Q", "price_1UqF1mELQRSdKeB6uuWRIc5g", "price_1UqF1oELQRSdKeB6yFllUay2", "price_1UqF1oELQRSdKeB6SaNUKqQv", "price_1UqF1pELQRSdKeB6IE8JlBY8", "price_1UqF1qELQRSdKeB6Gp0MYsoX", "price_1UqF1rELQRSdKeB6VFCGfm2x"]; // + v2 $49-$149 // legacy state $149, national $297, then legacy state-band library $297/$249/$199/$149/$99/$79
export const LIBRARY_AMOUNTS = [4900, 5900, 6900, 7900, 8900, 9900, 14900, 19900, 24900, 29700];

// Contact Enrichment add-on: monthly +$50 state / +$100 national;
// annual +$600/yr state / +$1,200/yr national (same per-month rate).
export const ENRICHMENT_PRICE_IDS: string[] = [
  "price_1UqF1kELQRSdKeB6xqNtkY8t", "price_1UqF1lELQRSdKeB6GCT6acRz", // v2 state monthly $19.99, annual $119.88
  "price_1Uq2mDELQRSdKeB6s4xvxZKn", "price_1Uq2mEELQRSdKeB6inhOb466", // monthly state, national
  "price_1Uq4nAELQRSdKeB6K9cOqUZp", "price_1Uq4nBELQRSdKeB6CDZNWUmM", // annual state, national
];
export const ENRICHMENT_AMOUNTS = [1999, 11988, 5000, 10000, 60000, 120000];
export const ENRICHMENT_PRICE_BY_PLAN_BILLING: Record<string, string> = {
  "state:monthly": ENRICHMENT_PRICE_IDS[0], // v2 $19.99
  "national:monthly": ENRICHMENT_PRICE_IDS[3], // $100
  "state:annual": ENRICHMENT_PRICE_IDS[1], // v2 $119.88
  "national:annual": ENRICHMENT_PRICE_IDS[4], // $600 (half of monthly rate x12)
};

function itemMeta(item: any): Record<string, unknown> {
  const price = item?.price || {};
  return { ...(price.metadata || {}), ...(typeof price.product === "object" ? price.product?.metadata || {} : {}) };
}
function itemName(item: any): string {
  const price = item?.price || {};
  return String((typeof price.product === "object" ? price.product?.name : "") || item?.description || "");
}

/** True if a checkout line item / subscription item is the enrichment add-on. */
export function isEnrichmentItem(item: any): boolean {
  const price = item?.price || {};
  if (price.id && ENRICHMENT_PRICE_IDS.includes(price.id)) return true;
  const meta = itemMeta(item);
  if (String(meta.enrichment).toLowerCase() === "true" || String(meta.addon).toLowerCase() === "enrichment") return true;
  return ENRICHMENT_AMOUNTS.includes(price.unit_amount) && /enrichment/i.test(itemName(item));
}

/** True if a checkout line item is the one-time full-library add-on. */
export function isLibraryItem(item: any): boolean {
  const price = item?.price || {};
  if (price.id && LIBRARY_PRICE_IDS.includes(price.id)) return true;
  const meta = itemMeta(item);
  if (String(meta.library).toLowerCase() === "true" || String(meta.addon).toLowerCase() === "library") return true;
  return LIBRARY_AMOUNTS.includes(price.unit_amount) && /library/i.test(itemName(item));
}

export function detectEnrichment(items: any[] | undefined | null): boolean {
  return Array.isArray(items) && items.some(isEnrichmentItem);
}
export function detectLibrary(items: any[] | undefined | null): boolean {
  return Array.isArray(items) && items.some(isLibraryItem);
}

export interface ClassifiedItems {
  plan: PlanKind | null;
  billing: BillingInterval | null;
  state: string | null;
  enriched: boolean;
  library: boolean;
  priceIds: string[];
  amounts: number[];
}

/** Classify checkout line items / subscription items into plan + billing +
 *  add-ons. Price IDs are authoritative; metadata and amounts are fallbacks. */
export function classifyItems(items: any[] | undefined | null): ClassifiedItems {
  const out: ClassifiedItems = { plan: null, billing: null, state: null, enriched: false, library: false, priceIds: [], amounts: [] };
  for (const item of items || []) {
    const price = item?.price || {};
    if (price.id) out.priceIds.push(price.id);
    if (typeof price.unit_amount === "number") out.amounts.push(price.unit_amount);
    if (isEnrichmentItem(item)) { out.enriched = true; continue; }
    if (isLibraryItem(item)) { out.library = true; continue; }
    const byId = price.id ? PLAN_PRICES[price.id] : undefined;
    const meta = itemMeta(item);
    const metaPlan = String(meta.plan || "").toLowerCase();
    const metaBilling = String(meta.billing_interval || meta.billing || "").toLowerCase();
    const recurringInterval = price.recurring?.interval;
    const byAmount = typeof price.unit_amount === "number" ? PLAN_AMOUNTS[price.unit_amount] : undefined;
    const plan = byId?.plan || (metaPlan === "national" || metaPlan === "state" ? (metaPlan as PlanKind) : byAmount?.plan)
      || (/national/i.test(itemName(item)) ? "national" : null);
    const billing = byId?.billing
      || (metaBilling === "annual" || metaBilling === "monthly" ? (metaBilling as BillingInterval) : undefined)
      || (recurringInterval === "year" ? "annual" : recurringInterval === "month" ? "monthly" : undefined)
      || byAmount?.billing;
    if (plan && !out.plan) out.plan = plan;
    if (billing && !out.billing) out.billing = billing;
    // Per-state product: state from the price ID map, else price/product metadata.
    const state = byId?.state || normalizeStateCode(meta.state_code) || normalizeStateCode(meta.state);
    if (state && !out.state) out.state = state;
  }
  return out;
}
export const LIVE_STATE_CODES = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH", "NC", "AZ", "IL", "MI", "TN", "NJ"];
const STATE_NAMES: Record<string, string> = {
  CA: "California", NY: "New York", VA: "Virginia", TX: "Texas", PA: "Pennsylvania",
  CT: "Connecticut", IN: "Indiana", WA: "Washington", CO: "Colorado", MO: "Missouri", FL: "Florida", OH: "Ohio", NC: "North Carolina", AZ: "Arizona", IL: "Illinois", MI: "Michigan", TN: "Tennessee", NJ: "New Jersey",
};

/** Map a checkout value such as "CA", "ca", "California" or "state_NY" to a live state code. */
export function normalizeStateCode(input: unknown): string | null {
  if (input == null) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  const up = raw.toUpperCase().replace(/^STATE[_-]/, "");
  if (LIVE_STATE_CODES.includes(up)) return up;
  const lower = raw.toLowerCase().replace(/[_-]+/g, " ");
  for (const [code, name] of Object.entries(STATE_NAMES)) {
    if (lower === name.toLowerCase() || lower.includes(name.toLowerCase())) return code;
  }
  return null;
}

/** Confirmation email for non-Texas Single State and National buyers; the first CSV follows from the next delivery run. */
export async function sendWelcomeConfirmation(env: Env, to: string, plan: string, stateCode: string, opts: { billing?: string; library?: boolean } = {}) {
  const label = plan === "national" || stateCode === "ALL"
    ? "all 18 live states (CA, NY, VA, TX, PA, CT, IN, WA, CO, MO, FL, OH, NC, AZ, IL, MI, TN, NJ)"
    : `${STATE_NAMES[stateCode] || stateCode} (${stateCode})`;
  const planName = plan === "national" ? "National" : "Single State";
  const html = `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">
<p>Thanks for subscribing to ${BRAND} ${planName}.</p>
<p>Your coverage: <strong>${escapeHtml(label)}</strong>.</p>
<p>Your first CSV will arrive by email with the next delivery run (about 8:15 a.m. Eastern). After that, Single State plans get a weekly digest every Monday and National gets a daily update only on days with new names — never a daily email with nothing new. Change cadence anytime on your account page.</p>
<p>${opts.billing === "annual" ? "Your annual plan includes the last year of records plus the next year of new filings, refreshed every day." : opts.library ? "Your one-time full library (last year) add-on means your first file contains the entire queue; after that, your file covers last month plus the current month." : "Your monthly plan covers last month plus the current month, refreshed every day. Annual billing includes the last year plus the next year; the full library (last year) is also a one-time add-on."}</p>
<p>To change your state or cancel, just reply to this email.</p>
<p>— ${BRAND}</p></div>`;
  const from = env.DELIVERY_FROM_EMAIL || `${BRAND} <leads@example.com>`;
  const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: `Welcome to ${BRAND}: your ${planName} subscription is active`, html }),
  });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok) throw new Error(`Resend error HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return (body as any).id as string | undefined;
}
