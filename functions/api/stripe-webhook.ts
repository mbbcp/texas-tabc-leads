// POST /api/stripe-webhook
// Verifies the Stripe signature, records the subscriber in Supabase, and emails the
// latest matching full CSV through Resend. The full data is fetched live from the
// official TABC feed at send time and is never written to the public site.
import {
  Env, verifyStripeSignature, stripeGet, normalizeMetro, sbUpsertSubscriber, sbUpdateBySubscription,
  sbUpdateByCustomer, sbLogDelivery, fetchPendingApplications, toPaidCsv, sendCsvEmail, mapStripeStatus,
  normalizeStateCode, sendWelcomeConfirmation, detectEnrichment, ENRICHMENT_AMOUNTS, classifyItems, sbClaimWelcome,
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
      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const s = event.data.object;
        // Recompute enrichment/billing from current items so changes stick.
        const enriched = await subscriptionEnriched(env, s);
        const classified = classifyItems(s.items?.data);
        const patch: Record<string, unknown> = {
          status: mapStripeStatus(s.status),
          current_period_end: s.current_period_end ? new Date(s.current_period_end * 1000).toISOString() : null,
          enriched,
        };
        if (classified.billing) patch.billing_interval = classified.billing;
        if (classified.plan) patch.plan = classified.plan;
        if (classified.plan === "national") patch.state_code = "ALL";
        else if (classified.state) patch.state_code = classified.state;
        // Annual includes the full library. Never clear library_access here:
        // a one-time library purchase must survive subscription updates.
        if (classified.billing === "annual") patch.library_access = true;
        // subscription.created usually arrives before the checkout upsert
        // creates the row; retry briefly so enrichment (carried in this
        // event's items, no API read-back needed) still lands. Don't let a
        // not-yet-active created status overwrite the checkout's active.
        if (event.type === "customer.subscription.created" && patch.status !== "active") delete patch.status;
        let rows = await sbUpdateBySubscription(env, s.id, patch);
        for (let i = 0; event.type === "customer.subscription.created" && (!rows || rows.length === 0) && i < 4; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          rows = await sbUpdateBySubscription(env, s.id, patch);
        }
        return json({ received: true, enriched, billing_interval: classified.billing });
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
  let enriched = String(session.metadata?.enriched).toLowerCase() === "true";
  let library = String(session.metadata?.library).toLowerCase() === "true";
  let classified = classifyItems(null);
  if (env.STRIPE_SECRET_KEY && session.id) {
    try {
      const items = await stripeGet(env, `checkout/sessions/${session.id}/line_items?limit=10&expand[]=data.price.product`);
      classified = classifyItems(items.data);
      enriched = enriched || classified.enriched;
      library = library || classified.library;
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
  // Per-state product price is authoritative; dropdown/metadata/client_reference_id are fallbacks.
  chosenState = classified.state || chosenState || normalizeStateCode(session.metadata?.state_code) || normalizeStateCode(session.metadata?.state) || normalizeStateCode(ref);

  const hint = String(classified.plan || planHint || "").toLowerCase();
  let plan: "state" | "national";
  if (hint === "national" || ref.toLowerCase() === "national") plan = "national";
  else plan = "state"; // Single State, the legacy Texas statewide link, and legacy Single Metro checkouts
  const billingMeta = String(session.metadata?.billing_interval || session.metadata?.billing || "").toLowerCase();
  const billing: "monthly" | "annual" = classified.billing
    || (billingMeta === "annual" ? "annual" : "monthly");
  const libraryAccess = billing === "annual" || library;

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
    billing_interval: billing,
    library_access: libraryAccess,
    ...(library ? { library_purchased_at: new Date().toISOString() } : {}),
    notes,
  });

  if (!paid) return { subscriber: saved?.id, status, delivered: false };
  if (saved?.welcome_sent_at) return { subscriber: saved?.id, status, delivered: false, note: "welcome already sent" };
  if (!env.RESEND_API_KEY) return { subscriber: saved?.id, status, delivered: false, note: "RESEND_API_KEY not set" };
  // completed + async_payment_succeeded can both fire for one checkout;
  // exactly one caller wins the atomic claim and sends the welcome email.
  const claimId = subscriptionId || `checkout_${session.id}`;
  if (!(await sbClaimWelcome(env, claimId))) {
    return { subscriber: saved?.id, status, delivered: false, note: "welcome already claimed" };
  }

  const coverage = plan === "national" ? "ALL" : stateCode;
  try {
    if (coverage === "TX" && enriched) {
      // Enriched TX buyers must never get the standard webhook file: the
      // enriched columns live in the daily delivery job's cache. Send the
      // confirmation now; the daily job sends the single Enriched welcome CSV.
      const resendId = await sendWelcomeConfirmation(env, email, plan, stateCode, { billing, library });
      await sbUpdateBySubscription(env, claimId, { welcome_sent_at: null });
      await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro: "tx-enriched", status: "sent", provider_id: resendId });
      return { subscriber: saved?.id, status, plan, state_code: stateCode, delivered: false, note: "confirmation sent; enriched first CSV via daily delivery" };
    }
    if (coverage === "TX") {
      // Texas: the live TABC feed is fetched here and the CSV is emailed right
      // away. Monthly without the library gets last + current month
      // (by filing date); annual/library gets the full queue.
      let rows = await fetchPendingApplications();
      if (!libraryAccess) {
        const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
        const filed = (r: any) => String(r.submission_date || r.application_submission_date || "").slice(0, 10);
        const windowed = rows.filter((r) => filed(r) >= cutoff);
        // Never-empty first file: seed with the most recent two months' worth.
        rows = windowed.length >= 25 ? windowed
          : [...rows].sort((a, b) => filed(b).localeCompare(filed(a))).slice(0, Math.max(100, windowed.length));
      }
      const { csv, count } = toPaidCsv(rows, metro);
      const resendId = await sendCsvEmail(env, { to: email, metro, csv, count, kind: "welcome" });
      await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro: "tx", row_count: count, status: "sent", provider_id: resendId });
      return { subscriber: saved?.id, status, plan, state_code: stateCode, delivered: true, rows: count };
    }
    // Other states and National: the multi-state files are built by the daily delivery job,
    // which sends the welcome CSV (welcome_sent_at stays empty until then). Send a confirmation now.
    const resendId = await sendWelcomeConfirmation(env, email, plan, stateCode, { billing, library });
    await sbUpdateBySubscription(env, claimId, { welcome_sent_at: null });
    await sbLogDelivery(env, { subscriber_id: saved?.id, email, kind: "welcome", metro: coverage.toLowerCase(), status: "sent", provider_id: resendId });
    return { subscriber: saved?.id, status, plan, state_code: stateCode, delivered: false, note: "confirmation sent; first CSV via daily delivery" };
  } catch (err: any) {
    await sbUpdateBySubscription(env, claimId, { welcome_sent_at: null }).catch(() => undefined);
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
