# Liquor Permit Leads: launch checklist

The site, data sync, and delivery code are built and pushed. Four setup steps take it live and able to accept payments. No secret values are stored in this repo.

## 1. Stripe: connect your bank and create the 2 Payment Links
1. In the [Stripe Dashboard](https://dashboard.stripe.com), finish account activation and add your bank account under **Settings -> Bank accounts and scheduling** (this is where payouts go).
2. Turn on **ACH Direct Debit** under **Settings -> Payment methods**.
3. Create product **Liquor Permit Leads: Single Metro**, price **$49.00 USD, recurring monthly**. Then go to **Payment Links -> New**, choose that product, and set it to collect the customer email. Under **Custom fields**, add a **Dropdown** labeled "Which metro?" with these options: Houston (Harris County), Dallas County, Austin (Travis County), San Antonio (Bexar County), Fort Worth (Tarrant County). Under payment methods, make sure **Card** and **ACH Direct Debit** are enabled. Create the link and copy its URL (`https://buy.stripe.com/...`).
4. Create product **Liquor Permit Leads — Single State**, price **$99.00 USD, recurring monthly**. Create a Payment Link for it with Card and ACH Direct Debit enabled, and copy its URL.
5. Paste the two URLs into `site/config.json` as `stripeMetroLink` and `stripeStatewideLink`, then commit and push. The Subscribe buttons will switch from the "checkout being connected" notice to Stripe checkout. Metro page buttons add `?client_reference_id=<metro>` automatically so the delivery system knows which metro was bought.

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
4. In Stripe, go to **Developers -> Webhooks -> Add endpoint**. Set the URL to `https://<your-pages-domain>/api/stripe-webhook` and select these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Copy the signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.
5. In GitHub, go to the repo's **Settings -> Secrets and variables -> Actions** and add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, and `DELIVERY_FROM_EMAIL`. The daily workflow uses them to email refreshed CSVs to active subscribers. Without them, the daily data refresh still runs and delivery is skipped.

## Optional: custom domain and search setup
- In Cloudflare Pages, go to **Custom domains** and add your domain (about $10-15/year if you still need to buy one). Then update `siteUrl`.
- Add the site to [Google Search Console](https://search.google.com/search-console) and submit `/sitemap.xml`.

## How delivery works
- A buyer pays through a Stripe Payment Link. Stripe calls `/api/stripe-webhook`, which verifies the signature and saves the subscriber (email, plan, metro, Stripe customer, status) to Supabase.
- The webhook fetches the live TABC feed, builds the full CSV for the buyer's metro or statewide, and emails it through Resend. ACH payments that are still processing are marked `pending_payment`, and the welcome email goes out when `checkout.session.async_payment_succeeded` arrives.
- Every day at 13:15 UTC, `.github/workflows/daily-sync.yml` refreshes `data/public-summary.json` (which triggers a Cloudflare redeploy) and emails active subscribers the updated CSV.
- Cancellations and failed payments update the subscriber status through the subscription and invoice webhook events, so daily delivery stops automatically.

## Local commands
```bash
npm run sync         # refresh data/public-summary.json from live TABC data
npm run build        # sync live TABC data + build dist/
npm run check        # verify dist pages, links, schema, and that no protected data is present
npm run export:paid -- --metro houston   # PRIVATE: full CSV into private/ (git-ignored)
npm run deliver      # daily subscriber delivery (needs secrets; skips otherwise)
```

