# Liquor Permit Leads: launch checklist

The site, data sync, and delivery code are built and pushed. Four setup steps take it live and able to accept payments. No secret values are stored in this repo.

## 1. Stripe: live products and Payment Links (done programmatically, 2026-12-23)
Two plans only, created in the live `liquorpermitleads` Stripe account (not sandbox/test). No manual dashboard product setup is needed. Automatic tax is not enabled; prices are flat as shown on the site.

| Plan | Price | Product | Price ID | Payment Link |
| --- | --- | --- | --- | --- |
| Single State | $99/mo | `prod_VreZG7r1S59neP` | `price_1UpvGVELQRSdKeB6kgKeBvRx` | https://buy.stripe.com/4gM7sL1om3xK1x5gsc1kA00 (`plink_1UpvJxELQRSdKeB64DLLgM5V`) |
| National | $199/mo | `prod_VreabrVrYkchKT` | `price_1UpvGyELQRSdKeB6onzKstdG` | https://buy.stripe.com/5kQ3cvgjg0lycbJ7VG1kA01 (`plink_1UpvauELQRSdKeB6heTWfUda`) |

- Both links accept card and ACH Direct Debit and carry `plan=state` / `plan=national` metadata on the product, price, Payment Link, and subscription.
- Single State requires the `state` dropdown at checkout: CA, NY, VA, TX, PA, CT, IN, WA, CO, MO. Site buttons also pass `client_reference_id=<state code>` (or `national`) as a fallback.
- The live links are in `site/config.json` as `stripeStateLink` and `stripeNationalLink`. The old test-mode metro/statewide links were removed.
- Still account-side, not code: confirm a payout bank account is attached in Stripe and clear any identity-verification requirement, or payouts will sit in the Stripe balance.

## 2. Supabase: create the subscriber tables
1. Create a free project at [supabase.com](https://supabase.com) (or use an existing one).
2. Open **SQL Editor**, paste the contents of `supabase/schema.sql`, and click **Run**.
3. Copy the **Project URL** and the **service_role** key from **Project Settings -> API**. The service_role key is server-only.

## 3. Resend: set up email delivery
1. Create a free account at [resend.com](https://resend.com) and add and verify a sending domain (for example your site's domain) under **Domains**.
2. Create an API key.
3. Pick the From address, for example `Liquor Permit Leads <leads@yourdomain.com>`.

## 4. Cloudflare Pages: deploy the site and add the secrets
1. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **Workers & Pages -> Create -> Pages -> Connect to Git**, authorize GitHub, and pick `mbbcp/texas-tabc-leads`.
2. Build settings: **Framework preset** = None, **Build command** = `npm run build`, **Build output directory** = `dist`. (`npm run build` pulls live TABC data, then generates the static site.) Deploy. You'll get a `https://texas-tabc-leads.pages.dev` URL. If Cloudflare assigns a different subdomain, update `siteUrl` in `site/config.json` (or set a `SITE_URL` build variable) so canonical tags, the sitemap, and llms.txt match.
3. Under the Pages project, go to **Settings -> Variables and Secrets** (Production) and add as encrypted secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (from the next step), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, and `DELIVERY_FROM_EMAIL`. Redeploy after adding them.
4. Stripe webhook: done programmatically 2026-12-23. Live endpoint `we_1UpvsAELQRSdKeB62KmQyHk6` -> `https://liquorpermitleads.com/api/stripe-webhook` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`. Its signing secret is set as `STRIPE_WEBHOOK_SECRET` in the Pages production environment (value not in this repo).
5. In GitHub, go to the repo's **Settings -> Secrets and variables -> Actions** and add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, and `DELIVERY_FROM_EMAIL`. The daily workflow uses them to email refreshed CSVs to active subscribers. Without them, the daily data refresh still runs and delivery is skipped.

## Optional: custom domain and search setup
- In Cloudflare Pages, go to **Custom domains** and add your domain (about $10-15/year if you still need to buy one). Then update `siteUrl`.
- Add the site to [Google Search Console](https://search.google.com/search-console) and submit `/sitemap.xml`.

## How delivery works
- A buyer pays through a Stripe Payment Link. Stripe calls `/api/stripe-webhook`, which verifies the signature and saves the subscriber (email, plan, state_code, Stripe customer, status) to Supabase.
- The webhook fetches the live TABC feed, builds the full CSV for the buyer's state (Texas welcome path; other states and National get a confirmation, then the daily multi-state delivery), and emails it through Resend. ACH payments that are still processing are marked `pending_payment`, and the welcome email goes out when `checkout.session.async_payment_succeeded` arrives.
- Every day at 13:15 UTC, `.github/workflows/daily-sync.yml` refreshes the redacted public summaries (which triggers a Cloudflare redeploy) and emails active subscribers the updated CSV.
- Cancellations and failed payments update the subscriber status through the subscription and invoice webhook events, so daily delivery stops automatically.

## Local commands
```bash
npm run sync         # refresh redacted summaries from live state data
npm run build        # sync live state data + build dist/
npm run check        # verify dist pages, links, schema, and that no protected data is present
npm run export:paid -- --metro houston   # PRIVATE: full CSV into private/ (git-ignored)
npm run deliver      # daily subscriber delivery (needs secrets; skips otherwise)
```


## Deployment note (2026-12-23)
The `texas-tabc-leads` Cloudflare Pages project is **direct-upload**, not Git-connected: merging to `main` does not deploy by itself. Connecting the GitHub repo through the API failed with Cloudflare error 8000011 (Pages Git installation issue), so production deploys are direct uploads built from the `main` commit (static `dist/` + compiled `functions/` worker + `_routes.json`), tagged with the commit hash. The live-links deploy and the webhook-secret redeploy were both done this way on 2026-12-23. Build config on the project is set to `npm run build` / `dist` for if/when Git connection is fixed in the dashboard.
