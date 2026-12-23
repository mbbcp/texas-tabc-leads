#!/usr/bin/env node
// PRIVATE server-side delivery (GitHub Actions only).
// Emails every active subscriber the latest full CSV for their plan/metro via Resend,
// and logs each delivery to Supabase. Skips cleanly if secrets are not configured.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, DELIVERY_FROM_EMAIL
import { fetchPendingApplications, toPaidCsv, METROS } from "./lib/tabc.mjs";

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY } = process.env;
const FROM = process.env.DELIVERY_FROM_EMAIL || "Liquor Permit Leads <leads@example.com>";
const DRY = process.argv.includes("--dry-run");

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || (!RESEND_API_KEY && !DRY)) {
  console.log("Delivery skipped: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / RESEND_API_KEY not configured.");
  process.exit(0);
}

const sb = (path, init = {}) =>
  fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });

const LABELS = Object.fromEntries(METROS.map((m) => [m.slug, m.label]));
LABELS.statewide = "Texas Statewide";

const res = await sb("subscribers?status=eq.active&select=id,email,plan,metro,welcome_sent_at");
if (!res.ok) throw new Error(`Supabase read failed HTTP ${res.status}: ${await res.text()}`);
const subs = await res.json();
console.log(`Active subscribers: ${subs.length}`);
if (!subs.length) process.exit(0);

const rows = await fetchPendingApplications();
const cache = new Map();
const csvFor = (metro) => {
  if (!cache.has(metro)) cache.set(metro, toPaidCsv(rows, { county: metro }));
  return cache.get(metro);
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let sent = 0, failed = 0;
const today = new Date().toISOString().slice(0, 10);

for (const s of subs) {
  const metro = s.plan === "statewide" ? "statewide" : s.metro || "statewide";
  const { csv, count } = csvFor(metro);
  const label = LABELS[metro] || metro;
  const welcome = !s.welcome_sent_at;
  if (DRY) { console.log(`[dry-run] ${s.email} -> ${metro} (${count} rows)`); continue; }
  let log = { subscriber_id: s.id, email: s.email, kind: welcome ? "welcome" : "daily", metro, row_count: count };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM,
        to: [s.email],
        subject: welcome
          ? `Welcome to Liquor Permit Leads: your ${label} pending liquor license leads`
          : `Liquor Permit Leads daily update: ${label} pending liquor license leads (${today})`,
        html: `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5"><p>${welcome ? "Thanks for subscribing to Liquor Permit Leads. " : ""}Attached is the latest list of pending Texas Alcoholic Beverage Commission (TABC) applications for ${esc(label)}.</p><p><strong>${count}</strong> pending applications are included, newest filings first.</p><p>You'll receive a refreshed file every day while your subscription is active. To change coverage or cancel, just reply to this email.</p><p>— Liquor Permit Leads</p></div>`,
        attachments: [{ filename: `liquor-permit-leads-${metro}-${today}.csv`, content: Buffer.from(csv, "utf8").toString("base64") }],
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend HTTP ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
    log = { ...log, status: "sent", provider_id: body.id };
    if (welcome) await sb(`subscribers?id=eq.${s.id}`, { method: "PATCH", body: JSON.stringify({ welcome_sent_at: new Date().toISOString() }) });
    sent++;
  } catch (e) {
    log = { ...log, status: "failed", error: String(e.message || e).slice(0, 500) };
    failed++;
    console.error(`Delivery failed for subscriber ${s.id}: ${e.message}`);
  }
  await sb("deliveries", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(log) });
}
console.log(`Deliveries sent: ${sent}, failed: ${failed}`);
if (failed && !sent) process.exit(1);

