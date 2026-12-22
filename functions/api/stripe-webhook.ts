// POST /api/stripe-webhook
// Verifies the Stripe signature, records the subscriber in Supabase, and emails the
// latest matching full CSV through Resend. The full data is fetched live from the
// official TABC feed at send time and is never written to the public site.
import {
  Env, verifyStripeSignature, stripeGet, normalizeMetro, sbUpsertSubscriber, sbUpdateBySubscription,
  sbUpdateByCustomer, sbLogDelivery, fetchPendingApplications, toPaidCsv, sendCsvEmail, mapStripeStatus,
} from "../_lib/shared";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }
  const payload = await request.text();
  const ok = await verifyStripeSignature(payload, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET);
  if (!ok) return json({ error: "Invalid signature" }, 400);

  let event: any;
  try { event = JSON.parse(payload); } catch { return json({ error: "Invalid JSON" }, 400); }

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object;
        if (session.mode !== "subscription") return json({ received: true, ignored: "not a subscription" });
        const result = await handleCheckout(env, session);
        return json({ received: true, ...result });
      }
      case "checkout.session.async_payment_failed": {
        const sub = event.data.object.subscription;
        if (sub) await sbUpdateBySubscription(env, sub, { status: "past_due" });
        return json({ received: true });
      }
      case "customer.subscription.updated": {
        const s = event.data.object;
        await sbUpdateBySubscription(env, s.id, {
          status: mapStripeStatus(s.status),
          current_period_end: s.current_period_end ? new Date(s.current_period_end * 1000).toISOString() : null,
        });
        return json({ received: true });
      }
      case "customer.subscription.deleted": {
        await sbUpdateBySubscription(env, event.data.object.id, { status: "canceled" });
        return json({ received: true });
      }
      case "invoice.payment_failed": {
        const customer = event.data.object.customer;
        if (customer) await sbUpdateByCustomer(env, customer, { status: "past_due" });
        return json({ received: true });
      }
      case "invoice.paid": {
        const customer = event.data.object.customer;
        if (customer) await sbUpdateByCustomer(env, customer, { status: "active" });
        return json({ received: true });
      }
      default:
        return json({ received: true, ignored: event.type });
    }
  } catch (err: any) {
    console.error("Webhook processing error", err?.message || err);
    // Non-2xx makes Stripe retry the event later.
    return json({ error: "Processing failed" }, 500);
  }
};

async function handleCheckout(env: Env, session: any) {
  const email: string | undefined = session.customer_details?.email || session.customer_email;
  if (!email) throw new Error("Checkout session has no customer email");
  const subscriptionId: string | null = typeof session.subscription === "string" ? session.subscription : session.subscription?.id || null;
  const customerId: string | null = typeof session.customer === "string" ? session.customer : session.customer?.id || null;

  // Determine plan and metro.
  let plan: string | null = session.metadata?.plan || null;
  let metro: string | null = normalizeMetro(session.metadata?.metro) || normalizeMetro(session.client_reference_id);
  for (const f of session.custom_fields || []) {
    const v = f?.dropdown?.value || f?.text?.value;
    const label = (f?.label?.custom || f?.key || "").toLowerCase();
    if (v && (label.includes("metro") || label.includes("coverage") || f.type === "dropdown")) {
      metro = metro || normalizeMetro(String(v).replace(/_/g, " "));
    }
  }
  if (!plan && env.STRIPE_SECRET_KEY && session.id) {
    const items = await stripeGet(env, `checkout/sessions/${session.id}/line_items?limit=5`);
    for (const li of items.data || []) {
      const price = li.price || {};
      if (price.metadata?.plan) plan = price.metadata.plan;
      if (!metro && price.metadata?.metro) metro = normalizeMetro(price.metadata.metro);
      if (!plan && typeof price.unit_amount === "number") plan = price.unit_amount >= 9900 ? "statewide" : "metro";
      if (!plan && li.description) plan = /statewide/i.test(li.description) ? "statewide" : null;
    }
  }
  if (!plan) plan = metro === "statewide" ? "statewide" : metro ? "metro" : "statewide";
  if (plan === "statewide") metro = "statewide";
  // Metro plan bought without a metro choice (generic pricing link, no dropdown): deliver statewide until the buyer tells us their metro.
  const metroMissing = plan === "metro" && (!metro || metro === "statewide");
  if (!metro) metro = "statewide";

  // ACH Direct Debit can complete checkout while payment is still processing.
  const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
  const status = paid ? "active" : "pending_payment";

  const saved = await sbUpsertSubscriber(env, {
    email,
    plan,
    metro,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId || `checkout_${session.id}`,
    stripe_checkout_session_id: session.id,
    status,
    notes: metroMissing ? "Metro plan purchased without metro selection; delivering statewide until confirmed." : null,
  });

  if (!paid) return { subscriber: saved?.id, status, delivered: false };
  if (saved?.welcome_sent_at) return { subscriber: saved?.id, status, delivered: false, note: "welcome already sent" };
  if (!env.RESEND_API_KEY) return { subscriber: saved?.id, status, delivered: false, note: "RESEND_API_KEY not set" };

  try {
    const rows = await fetchPendingApplications();
    const { csv, count } = toPaidCsv(rows, metro);
    const resendId = await sendCsvEmail(env, { to: email, metro, csv, count, kind: "welcome" });
    await sbUpdateBySubscription(env, subscriptionId || `checkout_${session.id}`, { welcome_sent_at: new Date().toISOString() });
    await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro, row_count: count, status: "sent", provider_id: resendId });
    return { subscriber: saved?.id, status, delivered: true, rows: count };
  } catch (err: any) {
    await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro, status: "failed", error: String(err?.message || err).slice(0, 500) });
    throw err;
  }
}

