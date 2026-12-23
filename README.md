# Liquor Permit Leads

Daily lead lists of **pending Texas liquor license applications**, built from the official Texas Alcoholic Beverage Commission (TABC) open-data feed on the Texas Open Data Portal (dataset `mxm5-tdpj`). The product is a static, SEO and AI-search optimized site on Cloudflare Pages, plus a protected Stripe, Supabase, and Resend delivery layer.

- Public site: live counts by county and metro, redacted preview rows (no street address, ZIP, or owner), pricing (Single State $99/mo for any one of 10 live states, National $199/mo for all 10), methodology, FAQ, JSON-LD (Dataset, Product, FAQPage), sitemap, robots.txt, llms.txt.
- Protected delivery: `functions/api/stripe-webhook.ts` verifies Stripe webhooks, stores subscribers in Supabase, and emails the full CSV through Resend. The daily GitHub Action refreshes public data and emails active subscribers.
- The full paid data is never written into `dist/`. The build fails if a CSV or protected field appears there.

See [LAUNCH.md](LAUNCH.md) for go-live steps.

