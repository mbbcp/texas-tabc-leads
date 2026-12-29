// POST /api/account
// Subscriber self-service for the Contact Enrichment add-on (Stripe's billing
// portal cannot hold two monthly prices on one product, so add/remove lives
// here; plan/card/cancel stay in the hosted portal).
//
// Flow: {action:"request", email} -> if a subscriber matches, email a magic
// link /account/?token=... (stateless HMAC token, 30 min expiry, signed with
// the Supabase service-role key — no new table). Response is identical for
// unknown emails (no enumeration).
// {action:"status", token} -> plan/state/enriched for the account page.
// {action:"add-enrichment"|"remove-enrichment", token} -> adds/removes the
// enrichment subscription item in Stripe (prorated), then flips
// subscribers.enriched directly; the customer.subscription.updated webhook
// also recomputes it. deliver-subscribers reads that flag to decide whether
// the next CSV includes the enriched contact columns.
import { BRAND, ENRICHMENT_PRICE_BY_PLAN_BILLING, isEnrichmentItem, sbUpdateBySubscription, type Env } from "../_lib/shared";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN_TTL_MS = 30 * 60 * 1000;
// Enrichment price/amount depend on plan + billing interval:
// monthly +$19.99 state / +$100 national; annual +$119.88/yr state / +$600/yr national.
const ENRICH_AMOUNT: Record<string, number> = {
  "state:monthly": 19.99, "national:monthly": 100, "state:annual": 119.88, "national:annual": 600,
};
const billingOf = (sub: any): "monthly" | "annual" => (sub.billing_interval === "annual" ? "annual" : "monthly");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

// Basic per-isolate rate limit (best effort; resets when the isolate recycles).
const hits = new Map<string, number[]>();
function rateLimited(key: string, limit = 5, windowMs = 15 * 60 * 1000): boolean {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > limit;
}

// ---------- stateless magic-link token ----------
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlDecode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(env: Env, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SUPABASE_SERVICE_ROLE_KEY!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("account:" + data)));
  return b64url(sig);
}

async function makeToken(env: Env, subscriberId: string, email: string): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ sub: subscriberId, email, exp: Date.now() + TOKEN_TTL_MS })));
  return payload + "." + (await hmac(env, payload));
}

async function verifyToken(env: Env, token: string): Promise<{ sub: string; email: string } | null> {
  const [payload, sig] = String(token || "").split(".");
  if (!payload || !sig || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const expected = await hmac(env, payload);
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(b64urlDecode(payload)));
    if (!data.sub || !data.email || Number(data.exp) < Date.now()) return null;
    return { sub: String(data.sub), email: String(data.email) };
  } catch {
    return null;
  }
}

// ---------- Supabase ----------
async function sbSelect(env: Env, query: string): Promise<any[]> {
  const res = await fetch(`${env.SUPABASE_URL!.replace(/\/$/, "")}/rest/v1/subscribers?${query}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY!, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  if (!res.ok) throw new Error(`Supabase select HTTP ${res.status}`);
  return (await res.json()) as any[];
}
const SUB_COLS = "id,email,plan,state_code,status,enriched,billing_interval,library_access,stripe_customer_id,stripe_subscription_id,created_at,delivery_cadence";
const SUB_COLS_LEGACY = "id,email,plan,state_code,status,enriched,stripe_customer_id,stripe_subscription_id,created_at";

async function selectSubscribers(env: Env, query: string): Promise<any[]> {
  try {
    return await sbSelect(env, query.replace("__COLS__", SUB_COLS));
  } catch {
    // billing/library migration not applied yet
    return sbSelect(env, query.replace("__COLS__", SUB_COLS_LEGACY));
  }
}

async function findSubscriber(env: Env, email: string): Promise<any | null> {
  const rows = await selectSubscribers(env, `email=eq.${encodeURIComponent(email)}&select=__COLS__&order=created_at.desc&limit=10`);
  return rows.find((r) => r.stripe_subscription_id && (r.status === "active" || r.status === "past_due"))
    || rows.find((r) => r.stripe_subscription_id)
    || rows[0]
    || null;
}

// ---------- Stripe ----------
function stripeKeyProblem(env: Env): string | null {
  const k = env.STRIPE_SECRET_KEY || "";
  if (!k) return "Billing is not configured on the server yet (missing STRIPE_SECRET_KEY). Please reply to any delivery email and we will make the change for you.";
  if (/^(sk|rk)_test_/.test(k)) return "Billing is configured with a Stripe test key, so live subscriptions cannot be changed here yet. Please reply to any delivery email and we will make the change for you.";
  return null;
}

async function stripe(env: Env, method: string, path: string, params?: Record<string, string>): Promise<any> {
  const base = env.STRIPE_API_BASE || "https://api.stripe.com/v1";
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(body?.error?.message || `Stripe API HTTP ${res.status}`);
  return body;
}

const planKind = (sub: any): "state" | "national" =>
  sub.plan === "national" || sub.state_code === "ALL" ? "national" : "state";

function statusPayload(sub: any) {
  const kind = planKind(sub);
  const billing = billingOf(sub);
  const enrichAmount = ENRICH_AMOUNT[kind + ":" + billing];
  return {
    ok: true,
    email: sub.email,
    plan: kind,
    planLabel: kind === "national" ? "National" : "Single State",
    stateCode: sub.state_code || null,
    status: sub.status,
    enriched: !!sub.enriched,
    billingInterval: billing,
    libraryAccess: billing === "annual" || !!sub.library_access,
    enrichAmount,
    enrichLabel: billing === "annual" ? "$" + enrichAmount.toLocaleString("en-US") + "/yr" : "$" + enrichAmount + "/mo",
    deliveryCadence: sub.delivery_cadence === "daily" || sub.delivery_cadence === "weekly" ? sub.delivery_cadence : (kind === "national" ? "daily" : "weekly"),
    deliveryCadenceIsDefault: !(sub.delivery_cadence === "daily" || sub.delivery_cadence === "weekly"),
  };
}

async function requestLink(env: Env, request: Request, body: any): Promise<Response> {
  const generic = json({ ok: true, message: "If that email has an active subscription, a sign-in link is on its way. It expires in 30 minutes." });
  if (typeof body.company_website === "string" && body.company_website.trim()) return generic; // honeypot
  const email = String(body.email || "").trim().toLowerCase().slice(0, 254);
  if (!EMAIL_RE.test(email)) return json({ error: "Please enter a valid email address." }, 400);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (rateLimited(`req:${ip}`) || rateLimited(`req:${email}`)) return generic;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.RESEND_API_KEY) {
    console.error("account: missing Supabase/Resend env");
    return generic;
  }
  try {
    const sub = await findSubscriber(env, email);
    if (!sub) return generic;
    const token = await makeToken(env, sub.id, sub.email);
    const site = (env.SITE_URL || new URL(request.url).origin).replace(/\/$/, "");
    const link = `${site}/account/?token=${encodeURIComponent(token)}`;
    const html = `<div style="font-family:Arial,sans-serif;color:#14213d;line-height:1.5">
<p>Here is your secure sign-in link for your ${BRAND} account:</p>
<p><a href="${esc(link)}">Open my account</a></p>
<p>Use it to add or remove Contact Enrichment and set email cadence (daily or weekly). The link expires in 30 minutes. If you did not request it, ignore this email.</p>
<p>— ${BRAND}</p></div>`;
    const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.DELIVERY_FROM_EMAIL || `${BRAND} <leads@example.com>`, to: [sub.email], subject: `Your ${BRAND} account sign-in link`, html }),
    });
    if (!res.ok) console.error("account magic-link email failed", res.status, (await res.text()).slice(0, 200));
  } catch (e: any) {
    console.error("account request error", e?.message || e);
  }
  return generic;
}

async function changeEnrichment(env: Env, sub: any, add: boolean): Promise<Response> {
  const problem = stripeKeyProblem(env);
  if (problem) return json({ ok: false, error: problem, code: "billing_not_configured" }, 503);
  if (!sub.stripe_subscription_id) return json({ ok: false, error: "No Stripe subscription is linked to this account. Please reply to any delivery email for help." }, 409);
  const kind = planKind(sub);
  const billing = billingOf(sub);
  const enrichLabel = statusPayload(sub).enrichLabel;
  try {
    const subscription = await stripe(env, "GET", `subscriptions/${encodeURIComponent(sub.stripe_subscription_id)}?expand[]=items.data.price.product`);
    const items: any[] = subscription?.items?.data || [];
    const existing = items.find(isEnrichmentItem);
    if (add && !existing) {
      await stripe(env, "POST", "subscription_items", {
        subscription: sub.stripe_subscription_id,
        price: ENRICHMENT_PRICE_BY_PLAN_BILLING[kind + ":" + billing],
        quantity: "1",
        proration_behavior: "always_invoice",
      });
    } else if (!add && existing) {
      await stripe(env, "DELETE", `subscription_items/${encodeURIComponent(existing.id)}`, { proration_behavior: "create_prorations" });
    }
    // Belt-and-suspenders: the subscription.updated webhook also sets this.
    await sbUpdateBySubscription(env, sub.stripe_subscription_id, { enriched: add }).catch((e) =>
      console.error("account enriched flag update failed (webhook will reconcile)", e?.message || e));
    return json({
      ...statusPayload({ ...sub, enriched: add }),
      message: add
        ? `Contact Enrichment added (+${enrichLabel}, prorated today). Your next CSV will include decision-maker contact columns.`
        : "Contact Enrichment removed (prorated credit applied). Your next CSV will be the standard file.",
    });
  } catch (e: any) {
    console.error("account enrichment change failed", e?.message || e);
    return json({ ok: false, error: "Stripe could not make that change: " + String(e?.message || e).slice(0, 200) }, 502);
  }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let body: any;
  try { body = await request.json(); } catch { return json({ error: "Invalid request body" }, 400); }
  const action = String(body?.action || "");
  if (action === "request") return requestLink(env, request, body);
  if (!["status", "add-enrichment", "remove-enrichment", "set-cadence"].includes(action)) return json({ error: "Unknown action." }, 400);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ ok: false, error: "Account lookup is not configured on the server yet." }, 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (rateLimited(`act:${ip}`, 30)) return json({ ok: false, error: "Too many requests. Try again in a few minutes." }, 429);
  const claims = await verifyToken(env, String(body?.token || ""));
  if (!claims) return json({ ok: false, error: "That sign-in link is invalid or expired. Request a new one above." }, 401);
  let sub: any;
  try {
    const rows = await selectSubscribers(env, `id=eq.${encodeURIComponent(claims.sub)}&select=__COLS__&limit=1`);
    sub = rows[0];
  } catch (e: any) {
    console.error("account lookup failed", e?.message || e);
    return json({ ok: false, error: "Account lookup failed. Try again shortly." }, 502);
  }
  if (!sub || String(sub.email).toLowerCase() !== claims.email.toLowerCase()) {
    return json({ ok: false, error: "That sign-in link is invalid or expired. Request a new one above." }, 401);
  }
  if (action === "status") return json(statusPayload(sub));
  if (action === "set-cadence") {
    const cadence = String(body?.cadence || "").toLowerCase();
    if (!["daily", "weekly"].includes(cadence)) return json({ ok: false, error: "Cadence must be daily or weekly." }, 400);
    try {
      const res = await fetch(`${env.SUPABASE_URL!.replace(/\/$/, "")}/rest/v1/subscribers?id=eq.${encodeURIComponent(sub.id)}`, {
        method: "PATCH",
        headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY!, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ delivery_cadence: cadence }),
      });
      if (!res.ok) throw new Error(`Supabase patch HTTP ${res.status}`);
    } catch (e: any) {
      console.error("account cadence update failed", e?.message || e);
      return json({ ok: false, error: "Could not save cadence yet. Try again shortly." }, 502);
    }
    return json({ ...statusPayload({ ...sub, delivery_cadence: cadence }),
      message: cadence === "weekly" ? "Email cadence set to weekly — one digest every Monday." : "Email cadence set to daily — only on days with new names, never an empty daily email." });
  }
  return changeEnrichment(env, sub, action === "add-enrichment");
};

export const onRequestGet: PagesFunction<Env> = async () => json({ error: "POST JSON with an action." }, 405);
