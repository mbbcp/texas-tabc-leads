// POST /api/stripe-webhook
// Verifies the Stripe signature, records the subscriber in Supabase, and emails the
// latest matching full CSV through Resend. The full data is fetched live from the
// official TABC feed at send time and is never written to the public site.
import {
  Env, verifyStripeSignature, stripeGet, normalizeMetro, sbUpsertSubscriber, sbUpdateBySubscription,
  sbUpdateByCustomer, sbLogDelivery, fetchPendingApplications, toPaidCsv, sendCsvEmail, mapStripeStatus,
  normalizeStateCode, sendWelcomeConfirmation, NATIONAL_PRICE_ID, detectEnrichment, ENRICHMENT_AMOUNTS,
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
        // Recompute enrichment from current items so add-on removal/addition sticks.
        const enriched = await subscriptionEnriched(env, s);
        await sbUpdateBySubscription(env, s.id, {
          status: mapStripeStatus(s.status),
          current_period_end: s.current_period_end ? new Date(s.current_period_end * 1000).toISOString() : null,
          enriched,
        });
        return json({ received: true, enriched });
      }
      case "customer.subscription.deleted": {
        await sbUpdateBySubscription(env, event.data.object.id, { status: "canceled", enriched: false });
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

  // Determine plan and state (two-plan model: Single State = 'state', National = 'national').
  const fields: any[] = Array.isArray(session.custom_fields) ? session.custom_fields : [];
  const fieldValue = (f: any) => f?.dropdown?.value || f?.text?.value || null;
  const ref = String(session.client_reference_id || "");

  const planHint: string | null = session.metadata?.plan || null;
  let pricePlan: string | null = null;
  const amounts: number[] = [];
  const priceIds: string[] = [];
  let enriched = String(session.metadata?.enriched).toLowerCase() === "true";
  if (env.STRIPE_SECRET_KEY && session.id) {
    try {
      const items = await stripeGet(env, `checkout/sessions/${session.id}/line_items?limit=10&expand[]=data.price.product`);
      enriched = enriched || detectEnrichment(items.data);
      for (const li of items.data || []) {
        const price = li.price || {};
        if (price.id) priceIds.push(price.id);
        if (!pricePlan && price.metadata?.plan) pricePlan = price.metadata.plan;
        if (typeof price.unit_amount === "number") amounts.push(price.unit_amount);
        if (!pricePlan && li.description && /national/i.test(li.description)) pricePlan = "national";
      }
    } catch (err: any) {
      console.error("Could not read checkout line items", err?.message || err);
    }
  }

  // State chosen in the required "Select your state" dropdown (custom field key "state").
  let chosenState: string | null = null;
  for (const f of fields) {
    const key = String(f?.key || "").toLowerCase();
    const label = String(f?.label?.custom || "").toLowerCase();
    if (key === "state" || (label.includes("state") && !label.includes("metro"))) {
      chosenState = chosenState || normalizeStateCode(fieldValue(f));
    }
  }
  chosenState = chosenState || normalizeStateCode(session.metadata?.state_code) || normalizeStateCode(session.metadata?.state) || normalizeStateCode(ref);

  const hint = String(planHint || pricePlan || "").toLowerCase();
  let plan: "state" | "national";
  if (hint === "national" || ref.toLowerCase() === "national" || priceIds.includes(NATIONAL_PRICE_ID) || amounts.includes(19900)) plan = "national";
  else plan = "state"; // Single State, the legacy Texas statewide link, and legacy Single Metro checkouts

  const stateCode = plan === "national" ? "ALL" : chosenState || "TX";
  const metro = "statewide"; // legacy column; coverage is driven by plan + state_code
  const notes = plan === "state" && !chosenState
    ? (hint === "metro" ? "Legacy Single Metro checkout; delivered as Single State (TX)." : "Single State checkout without a detected state selection; defaulted to TX.")
    : null;

  // ACH Direct Debit can complete checkout while payment is still processing.
  const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
  const status = paid ? "active" : "pending_payment";

  const saved = await sbUpsertSubscriber(env, {
    email,
    plan,
    metro,
    state_code: stateCode,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId || `checkout_${session.id}`,
    stripe_checkout_session_id: session.id,
    status,
    enriched,
    notes,
  });

  if (!paid) return { subscriber: saved?.id, status, delivered: false };
  if (saved?.welcome_sent_at) return { subscriber: saved?.id, status, delivered: false, note: "welcome already sent" };
  if (!env.RESEND_API_KEY) return { subscriber: saved?.id, status, delivered: false, note: "RESEND_API_KEY not set" };

  const coverage = plan === "national" ? "ALL" : stateCode;
  try {
    if (coverage === "TX") {
      // Texas: the live TABC feed is fetched here and the full CSV is emailed right away.
      const rows = await fetchPendingApplications();
      const { csv, count } = toPaidCsv(rows, metro);
      const resendId = await sendCsvEmail(env, { to: email, metro, csv, count, kind: "welcome" });
      await sbUpdateBySubscription(env, subscriptionId || `checkout_${session.id}`, { welcome_sent_at: new Date().toISOString() });
      await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro: "tx", row_count: count, status: "sent", provider_id: resendId });
      return { subscriber: saved?.id, status, plan, state_code: stateCode, delivered: true, rows: count };
    }
    // Other states and National: the multi-state files are built by the daily delivery job,
    // which sends the welcome CSV (welcome_sent_at stays empty until then). Send a confirmation now.
    const resendId = await sendWelcomeConfirmation(env, email, plan, stateCode);
    await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro: coverage.toLowerCase(), status: "sent", provider_id: resendId });
    return { subscriber: saved?.id, status, plan, state_code: stateCode, delivered: false, note: "confirmation sent; first CSV via daily delivery" };
  } catch (err: any) {
    await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro, status: "failed", error: String(err?.message || err).slice(0, 500) });
    throw err;
  }
}


/** Enrichment state from a subscription's current items (handles add-on removal).
 *  Subscription item prices carry product as an ID, so amount-matching items
 *  get one product lookup to confirm the Enrichment name/metadata. */
async function subscriptionEnriched(env: Env, sub: any): Promise<boolean> {
  const items: any[] = sub?.items?.data || [];
  if (detectEnrichment(items)) return true;
  if (!env.STRIPE_SECRET_KEY) return false;
  for (const item of items) {
    const price = item?.price || {};
    if (!ENRICHMENT_AMOUNTS.includes(price.unit_amount) || typeof price.product !== "string") continue;
    try {
      const product = await stripeGet(env, `products/${price.product}`);
      if (detectEnrichment([{ ...item, price: { ...price, product } }])) return true;
    } catch (err: any) {
      console.error("Could not read enrichment product", err?.message || err);
    }
  }
  return false;
}
