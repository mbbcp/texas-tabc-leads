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
    ? `Welcome to ${BRAND}: your ${label} pending liquor license leads`
    : `${BRAND} daily update: ${label} pending liquor license leads (${today})`;
  const intro = opts.kind === "welcome"
    ? `Thanks for subscribing to ${BRAND}. Attached is the latest list of pending Texas Alcoholic Beverage Commission (TABC) applications for ${label}.`
    : `Attached is today's refreshed list of pending TABC applications for ${label}.`;
  const html = `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">
<p>${escapeHtml(intro)}</p>
<p><strong>${opts.count}</strong> pending applications are included in the attached CSV, newest filings first.</p>
<p>Columns include application ID, license type and name, primary/subordinate flag, status, filing date, trade name, owner/legal entity, street address, city, county, and ZIP. Rows sharing a primary license ID belong to the same location.</p>
<p>You'll receive a refreshed file every day while your subscription is active. To change coverage or cancel, just reply to this email.</p>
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
      attachments: [{ filename: `liquor-permit-leads-${opts.metro === "statewide" ? "tx" : opts.metro}-${today}.csv`, content: toBase64(opts.csv) }],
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

export async function sbUpsertSubscriber(env: Env, sub: Record<string, unknown>) {
  const post = (body: Record<string, unknown>) => fetch(`${env.SUPABASE_URL}/rest/v1/subscribers?on_conflict=stripe_subscription_id`, {
    method: "POST",
    headers: sbHeaders(env, { Prefer: "resolution=merge-duplicates,return=representation" }),
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
  });
  let res = await post(sub);
  if (!res.ok && "enriched" in sub) {
    // Enrichment migration not applied yet: retry without the new column.
    const text = await res.text();
    if (/enriched/.test(text)) { const { enriched, ...rest } = sub; res = await post(rest); }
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
  if (!res.ok && "enriched" in patch) {
    const text = await res.text();
    if (/enriched/.test(text)) { const { enriched, ...rest } = patch; res = await send(rest); }
    else throw new Error(`Supabase update failed HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`Supabase update failed HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as any[];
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


export const NATIONAL_PRICE_ID = "price_1UpvGyELQRSdKeB6onzKstdG";
// Contact Enrichment add-on (Stripe optional item at checkout):
//   Single State $99 + $50/mo = $149; National $199 + $100/mo = $299.
// Fill in the live enrichment price IDs once created; detection also works
// without them via price/product metadata and amount+name fallback below.
export const ENRICHMENT_PRICE_IDS: string[] = ["price_1Uq2mDELQRSdKeB6s4xvxZKn", "price_1Uq2mEELQRSdKeB6inhOb466"];
export const ENRICHMENT_AMOUNTS = [5000, 10000]; // cents: state add-on, national add-on

/** True if a checkout line item / subscription item is the enrichment add-on. */
export function isEnrichmentItem(item: any): boolean {
  const price = item?.price || {};
  if (price.id && ENRICHMENT_PRICE_IDS.includes(price.id)) return true;
  const meta = { ...(price.metadata || {}), ...(typeof price.product === "object" ? price.product?.metadata || {} : {}) };
  if (String(meta.enrichment).toLowerCase() === "true" || String(meta.addon).toLowerCase() === "enrichment") return true;
  const name = String((typeof price.product === "object" ? price.product?.name : "") || item?.description || "");
  return ENRICHMENT_AMOUNTS.includes(price.unit_amount) && /enrichment/i.test(name);
}

export function detectEnrichment(items: any[] | undefined | null): boolean {
  return Array.isArray(items) && items.some(isEnrichmentItem);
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

/** Confirmation email for non-Texas Single State and National buyers; the first CSV follows from the daily delivery. */
export async function sendWelcomeConfirmation(env: Env, to: string, plan: string, stateCode: string) {
  const label = plan === "national" || stateCode === "ALL"
    ? "all 18 live states (CA, NY, VA, TX, PA, CT, IN, WA, CO, MO, FL, OH, NC, AZ, IL, MI, TN, NJ)"
    : `${STATE_NAMES[stateCode] || stateCode} (${stateCode})`;
  const planName = plan === "national" ? "National" : "Single State";
  const html = `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">
<p>Thanks for subscribing to ${BRAND} ${planName}.</p>
<p>Your coverage: <strong>${escapeHtml(label)}</strong>.</p>
<p>Your first full CSV will arrive by email with the next daily delivery (about 8:15 a.m. Eastern), and a refreshed file will follow every day while your subscription is active.</p>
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
