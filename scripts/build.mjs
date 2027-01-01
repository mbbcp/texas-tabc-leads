#!/usr/bin/env node
// Builds the static Liquor Permit Leads site (liquorpermitleads.com) into dist/.
// Inputs: site/config.json, site/data/states-summary.json (redacted multi-state
// summary written by scripts/sync-states.mjs) and data/public-summary.json (legacy Texas).
// Only redacted public data is copied into dist/.
import { mkdir, readFile, writeFile, rm, cp } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";
import { budgetForPermit, BUDGET_CAVEAT } from "./lib/budget.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const cfg = JSON.parse(await readFile(path.join(root, "site", "config.json"), "utf8"));
// Content-hash versioned asset URLs: unversioned /lead-form.js + /styles.css
// let browsers run a stale cached script against new markup (toggle moved,
// card text never updated). Hash changes only when the file changes.
const ASSET_V = Object.fromEntries(["styles.css", "preview.js", "states.js", "lead-form.js", "account.js", "nav.js"].map((f) =>
  [f, createHash("sha256").update(readFileSync(path.join(root, "site", f))).digest("hex").slice(0, 8)]));
const asset = (f) => "/" + f + "?v=" + ASSET_V[f];
const SITE = (process.env.SITE_URL || cfg.siteUrl).replace(/\/$/, "");
const BRAND = cfg.brand || "Liquor Permit Leads";
const TARGET_DOMAIN = cfg.targetDomain || "liquorpermitleads.com";
// Pricing restructure (2026-12-24): monthly = last month + current month;
// annual paid upfront = last year + next year included. PRICE_STATE/PRICE_NATIONAL.toFixed(2) are
// the annual per-month equivalents (the headline launch prices).
const PRICE_NATIONAL = cfg.priceNationalAnnualMonthly || 99.5;
const PRICE_NATIONAL_MONTHLY = cfg.priceNationalMonthly || 199;
const PRICE_NATIONAL_ANNUAL = cfg.priceNationalAnnual || 1194;
// Scaled Single State pricing (2026-12-24): each state is its own Stripe
// product ("California Liquor Permit Leads") with exactly two prices
// (annual/monthly), priced by venues tracked, $39/mo floor (covers feed
// upkeep) up to CA $199/mo annual-equivalent. National is its own product.
const STATE_PRODUCTS = cfg.stateProducts || {};
const pricingForState = (code) => STATE_PRODUCTS[code] || null;
const STATE_PRICING_LIST = Object.values(STATE_PRODUCTS);
const PRICE_STATE_MIN = Math.min(...STATE_PRICING_LIST.map((p) => p.annual));
const PRICE_STATE_MAX = Math.max(...STATE_PRICING_LIST.map((p) => p.annual));
const PRICE_STATE_MONTHLY_MIN = Math.min(...STATE_PRICING_LIST.map((p) => p.monthly));
const PRICE_STATE_MONTHLY_MAX = Math.max(...STATE_PRICING_LIST.map((p) => p.monthly));
const PRICE_LIBRARY_STATE_MIN = Math.min(...STATE_PRICING_LIST.map((p) => p.library));
const PRICE_LIBRARY_STATE_MAX = Math.max(...STATE_PRICING_LIST.map((p) => p.library));
const STATE_RANGE = "$" + PRICE_STATE_MIN + "\u2013$" + PRICE_STATE_MAX + "/mo billed annually";
// e.g. "CA $199, NY $149, VA/OH/FL $119, ..." grouped by annual price.
const STATE_PRICE_EXAMPLES = Object.entries(STATE_PRODUCTS).reduce((groups, [code, p]) => {
  const g = groups.find((x) => x.annual === p.annual);
  if (g) g.codes.push(code); else groups.push({ annual: p.annual, codes: [code] });
  return groups;
}, []).map((g) => g.codes.join("/") + " $" + g.annual).join(", ");
const PRICE_LIBRARY_NATIONAL = cfg.priceLibraryNational || 149;
const PRICE_ENRICH_STATE = 19.99; // Contact Enrichment add-on, Single State monthly
const PRICE_ENRICH_NATIONAL = 100; // Contact Enrichment add-on, National monthly
const PRICE_ENRICH_STATE_ANNUAL = 119.88;
const PRICE_ENRICH_NATIONAL_ANNUAL = 600;
const ENRICH_EXPECTATIONS = "Realistic expectations: emails are limited because most venues do not have a domain or website yet \u2014 the liquor permit is one of the first things that gets done, which makes these great website leads too. Enrichment returns the best-known contact where one can be found, not a guaranteed contact on every row. In our current enriched files, about half of venues (53%) have a named decision-maker and nearly half (48%) have a phone number \u2014 a published business/venue number you can call to reach the operation, never a personal cell or private direct line. Email is a bonus where a business domain exists (about 1 in 10 venues; a subset verified deliverable, noted in the evidence column). Even without an email, there is enough information to swing by if you are local, send a mailer, or do additional local sleuthing once you have the data points. Coverage fills in over time: secondary enrichment passes re-check venues as they publish websites and listings, so rows that start blank can gain contacts in later files.";
const MANAGE_SUBSCRIPTION_URL = "https://billing.stripe.com/p/login/4gM7sL1om3xK1x5gsc1kA00"; // Stripe hosted billing portal login
const summaryPath = path.join(root, "site", "data", "states-summary.json");
if (!existsSync(summaryPath)) {
  console.error("site/data/states-summary.json missing; run node scripts/sync-states.mjs first");
  process.exit(1);
}
const DATA = JSON.parse(await readFile(summaryPath, "utf8"));
const cleanDisplayText = (v) => v
  .replace(/\bTABC license type\b/g, "License type")
  .replaceAll(" (Chicago BACP)", " (Chicago)")
  .replace(/\bABC Internet Retailer\b/g, "Internet Retailer");
// Normalize display labels in memory; the sync files themselves are unchanged.
function normalizeDisplayData(value) {
  if (Array.isArray(value)) value.forEach((v, i) => {
    if (typeof v === "string") value[i] = cleanDisplayText(v);
    else normalizeDisplayData(v);
  });
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "sourceMeta" || k === "source") continue;
      if (typeof v === "string") value[k] = cleanDisplayText(v);
      else normalizeDisplayData(v);
      const cleaned = cleanDisplayText(k);
      if (cleaned !== k) {
        value[cleaned] = value[k];
        delete value[k];
      }
    }
  }
}
normalizeDisplayData(DATA);
const legacyPath = path.join(root, "data", "public-summary.json");
const LEGACY = existsSync(legacyPath) ? JSON.parse(await readFile(legacyPath, "utf8")) : null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso);
  return isNaN(d) ? "" : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "America/New_York" });
};
const genDate = fmtDate(DATA.generatedAt);
const N = DATA.national;
const STATE_COUNT = STATES.length;
const PENDING_STATE_COUNT = STATES.filter((s) => s.feedKind === "pending" || s.feedKind === "mixed").length;
const ISSUED_STATE_COUNT = STATES.filter((s) => s.feedKind === "newly-issued" || s.feedKind === "mixed").length;
const PENDING_STATE_NAMES = STATES.filter((s) => s.feedKind === "pending").map((s) => s.name).join(", ");
const ISSUED_STATE_NAMES = STATES.filter((s) => s.feedKind === "newly-issued").map((s) => s.name).join(", ");
// Coverage framing. State populations are 2024 Census Bureau population
// estimates (rounded); US total is the 2024 estimate (~340.1M). The covered
// share is computed from the live STATES set, so adding a state (add its
// population here) updates the percentage everywhere automatically.
const STATE_POPULATION_2024 = { CA: 39431263, TX: 31290015, FL: 23372215, NY: 19867248, PA: 13059454, OH: 11883137, NC: 11046024, VA: 8811195, WA: 7958418, AZ: 7582384, IN: 6924275, CO: 5957493, MO: 6245466, CT: 3675069, IL: 12710000, MI: 10140000, TN: 7227000, NJ: 9500000 };
const US_POPULATION_2024 = 340110988;
const TOP10_STATES = ["CA", "TX", "FL", "NY", "PA", "IL", "OH", "GA", "NC", "MI"]; // 10 largest states, 2024 Census estimates
const COVERED_CODES = STATES.map((s) => s.code).sort((a, b) => (STATE_POPULATION_2024[b] || 0) - (STATE_POPULATION_2024[a] || 0)); // largest first
const COVERED_POPULATION = COVERED_CODES.reduce((sum, c) => sum + (STATE_POPULATION_2024[c] || 0), 0);
const COVERAGE_PCT = Math.round((COVERED_POPULATION / US_POPULATION_2024) * 100);
const METRO_COUNT = STATES.reduce((sum, s) => sum + s.metros.length, 0);
const TOP10_COVERED = TOP10_STATES.filter((c) => COVERED_CODES.includes(c)).length;
const COVERAGE_LINE = STATE_COUNT + " states \u00b7 " + METRO_COUNT + " metros \u00b7 ~" + COVERAGE_PCT + "% of the US population \u2014 including " + TOP10_COVERED + " of the 10 largest states";
// National product-description coverage: framed by share of new venue openings,
// not population share / largest-states count (hero + why-not-50 FAQ keep COVERAGE_LINE).
const NATIONAL_COVERAGE_LINE = STATE_COUNT + " states \u00b7 " + METRO_COUNT + " metros \u2014 covering an estimated 68\u201375% of new venue openings in the US";
const WHY_NOT_ALL_50_FAQ = ["Why doesn\u2019t National include all 50 states?",
  "Because National is built to cover most of the market reliably, not every state thinly. We cover the states where openings concentrate and a dependable daily feed can be maintained: " + COVERAGE_LINE + " \u2014 " + COVERED_CODES.join(", ") + ". In most remaining states a dependable daily feed would mean fragile, manual collection for comparatively few added leads. Maintaining that coverage relative to the added leads would force us to raise prices for everyone. Instead we add a state when a reliable feed can be maintained \u2014 and National subscribers get every new state included at no extra charge."];
const BUDGET_FAQ = ["What is the Est. Project Budget column?",
  "With Contact Enrichment (and in the free sample CSVs), every row carries an estimated project-budget band \u2014 Under $100k, $100\u2013300k, $300\u2013750k, $750k\u2013$2M, or $2M+ \u2014 plus a short Budget Basis and a Budget Confidence rating, so you can sort and filter by project size in seconds (for example, only $300k+ projects in your state). " + BUDGET_CAVEAT + " Transfers are banded one step lower, on a refresh / key-money assumption rather than a new buildout."];
const SOURCE_FAQ = ["Where does the data come from?",
  "We provide new liquor license applications and newly issued licenses across " + STATE_COUNT + " states, deduplicated and delivered as CSV. Every venue is labeled by status. Files are sent by email — Single State weekly on Mondays, National daily only when there are new names. Permit codes and formats differ state to state; the file you receive is one consistent format across all coverage."];
// Library vs current-month breakout (dynamic, never hardcoded): total
// venues tracked = current-month new leads (first seen last 30 days) +
// full library (last year) remainder.
const TOTAL_RECORDS = N.allTotal || 0;
const NEW30 = N.newLast30 || 0;
const LIBRARY_RECORDS = Math.max(0, TOTAL_RECORDS - NEW30);
const pctOf = (n) => TOTAL_RECORDS ? Math.round((n / TOTAL_RECORDS) * 100) : 0;
const NEW30_PCT = pctOf(NEW30);
const LIBRARY_PCT = TOTAL_RECORDS ? 100 - NEW30_PCT : 0;
// New-leads/mo* = last-30-day first-seen average (footnoted). No consistent
// 90/180-day average exists yet: first-seen began 2026-12-23, dated-feed
// windows are survivor-biased/capped, undated states publish no dates.
// Switch to trailing 90d ~2027-03-23, then 180d ~2027-06-21 (needs CI
// seen-ids persistence). See docs/pricing-library.md.
const NEW_LEADS_FOOTNOTE = "* New-leads-per-month figures are recent averages based on the last 30 days of tracked filings. Actual monthly volume for any state, and nationally, can vary significantly based on seasonality, regulatory changes, local board schedules, economic conditions, and other factors affecting liquor permit applications. Past volume does not guarantee future lead counts.";
const RENEWAL_FOOTNOTE = "Cost-per-lead figures use first-year launch (promo) pricing. Renewal prices may change.";
const newLeadsFootnoteHtml = '<p class="muted small new-leads-footnote">' + NEW_LEADS_FOOTNOTE + " " + RENEWAL_FOOTNOTE + "</p>";
const BREAKOUT_LINE = fmt(TOTAL_RECORDS) + " venues in the process of opening: " + fmt(NEW30) + " new in the last 30 days (" + NEW30_PCT + "% current month) + " + fmt(LIBRARY_RECORDS) + " in the full library (last year) (" + LIBRARY_PCT + "%)";
// "Full library" made concrete: the entire current queue outside the most
// recent 30-day batch (total minus newLast30), nationally and per state.
// Annual includes it on day one; monthly sells it as a one-time add-on.
// First-year per-lead math counts the day-one library plus a year of new adds.
const libraryRecordsFor = (code) => { const d = DATA.states[code] || {}; return Math.max(0, (d.count || 0) - (d.newLast30 || 0)); };
const centsLabel = (price, count) => { if (!count) return ""; const c = (price * 100) / count; return c < 10 ? "\u2248" + c.toFixed(1) + "\u00a2" : c < 100 ? "\u2248" + Math.round(c) + "\u00a2" : "\u2248$" + (c / 100).toFixed(2); };
const approxLeads = (n) => "~" + fmt(Math.round(n / 100) * 100);
const NAT_FIRST_YEAR_LEADS = TOTAL_RECORDS + NEW30 * 12; // last year day one + next year
const NAT_FIRST_YEAR_PER_LEAD = centsLabel(PRICE_NATIONAL_ANNUAL, NAT_FIRST_YEAR_LEADS);
const NAT_MONTHLY_PER_LEAD = centsLabel(PRICE_NATIONAL_MONTHLY, NEW30 * 2); // last + current month
const TX_PRICING = pricingForState("TX");
const TX_NEW30 = (DATA.states.TX || {}).newLast30 || 0;
const TX_LIBRARY_RECORDS = libraryRecordsFor("TX");
const TX_FIRST_YEAR_LEADS = ((DATA.states.TX || {}).count || 0) + TX_NEW30 * 12;
const TX_FIRST_YEAR_PER_LEAD = TX_PRICING ? centsLabel(TX_PRICING.annual * 12, TX_FIRST_YEAR_LEADS) : "";
const TX_MONTHLY_PER_LEAD = TX_PRICING ? centsLabel(TX_PRICING.monthly, TX_NEW30 * 2) : "";
const STATE_PRICE_FAQ = ["Why do Single State prices differ by state?",
  "Single State is priced by the number of venues tracked in that state, so you pay in proportion to the size of the file: " + STATE_RANGE + " (" + STATE_PRICE_EXAMPLES + "). California has the most venues opening, so it sits at the top; smaller states sit at the $" + PRICE_STATE_MIN + " floor, which covers keeping that state\u2019s feed maintained daily. The one-time library add-on scales the same way ($" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + "). National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually for all " + STATE_COUNT + " states \u2014 barely more than the largest single state, for every state."];
const LIBRARY_FAQS = [
  ["What do monthly and annual include?",
   "Same structure, different window. Monthly: last month + current month (~" + fmt(NEW30*2) + " venues nationally in your first file), refreshed daily. Annual: last year + next year \u2014 the full " + fmt(TOTAL_RECORDS) + "-venue queue on day one, plus every new filing for 12 months. On monthly, the full library (last year) is a one-time add-on ($" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " by state / $" + PRICE_LIBRARY_NATIONAL + " National). Counting last year day one, National annual is " + NAT_FIRST_YEAR_PER_LEAD + "/lead in year one vs " + NAT_MONTHLY_PER_LEAD + "/lead monthly first file, vs $70\u2013$150 elsewhere."],
  ["Why does the subscription cover new permits, with the library separate?",
   "Plainly: so nobody scrapes the whole database once and disappears. The subscription is the alerts product \u2014 every new permit as it files, last month + current month, refreshed daily. The existing queue (" + fmt(LIBRARY_RECORDS) + " venues outside the last 30-day batch, " + LIBRARY_PCT + "% of everything we track) is the full library: it is included free when you pay annually, or available to monthly subscribers as a one-time add-on ($" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " by state / $" + PRICE_LIBRARY_NATIONAL + " National, under 1\u00a2 per venue nationally). Either way you also get the ~" + fmt(NEW30) + " new leads a month* (" + NEW30_PCT + "% of the total) that keep the file current."],
  ["What does annual billing include?",
   "Last year plus next year, as a perk for paying upfront: the entire active queue (" + fmt(N.pendingTotal) + " open applications plus " + fmt(N.newlyIssuedTotal) + " newly issued licenses, " + fmt(TOTAL_RECORDS) + " venues) in your file, plus every new add as it files. Single State is " + STATE_RANGE + " depending on the state (priced by venues tracked); National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr. Monthly billing ($" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo by state, $" + PRICE_NATIONAL_MONTHLY + "/mo national) covers last month + current month, with the full library (last year) as a one-time add-on at checkout."],
  ["Is there a portal or analytics dashboard?",
   "Not yet \u2014 delivery is a CSV by email (Single State weekly on Mondays; National daily only on days with new names; change cadence on your account page), which drops straight into any CRM or spreadsheet. A portal with lead history, analytics, and better management tools is planned as part of a future premium tier; no date promised. Annual and library subscribers' history is already being accumulated for it."],
];
const pages = [];

const stateData = (st) => DATA.states[st.code] || { count: 0, topAreas: [], permitTypes: [], samples: [], metros: {}, statuses: {}, freshestDate: "" };
const metroData = (st, m) => stateData(st).metros[m.slug] || { count: 0, permitTypes: [], samples: [], freshestDate: "" };
const isIssued = (st) => st.feedKind === "newly-issued";
const isMixed = (st) => st.feedKind === "mixed";
const kindBadge = (st) => isIssued(st)
  ? '<span class="badge badge-issued">Newly issued licenses</span>'
  : isMixed(st)
    ? '<span class="badge badge-pending">Pending subset</span> <span class="badge badge-issued">Newly issued licenses</span>'
    : '<span class="badge badge-pending">Pending applications</span>';
const nounFor = (st) => isIssued(st) ? "newly issued licenses" : isMixed(st) ? "pending subset & newly issued licenses" : (st.code === "WA" ? "new applications (last 30 days)" : "pending applications");
const feedLabelFor = (st) => isIssued(st) ? "Newly issued licenses" : isMixed(st) ? "Pending subset + newly issued licenses" : st.code === "WA" ? "New applications (last 30 days)" : "Pending applications";
const statePath = (st) => "/states/" + st.slug + "/";
const metroPath = (st, m) => "/states/" + st.slug + "/" + m.slug + "/";
const ALL_METROS = STATES.flatMap((st) => st.metros.map((m) => ({ st, m })));

function checkout(plan, ref, billing = "annual") {
  const pricing = plan === "state" && ref ? pricingForState(ref) : null;
  const base = plan === "national"
    ? (billing === "monthly" ? cfg.stripeNationalMonthlyLink : cfg.stripeNationalAnnualLink)
    : pricing ? (billing === "monthly" ? pricing.linkMonthly : pricing.linkAnnual) : "/states/";
  if (!base) return "/pricing/#checkout-setup";
  const r = plan === "national" ? "national" : ref || "state";
  return base + (base.includes("?") ? "&" : "?") + "client_reference_id=" + encodeURIComponent(r);
}
const checkoutAttrs = (href) => (href.startsWith("http") ? ' rel="noopener" data-checkout="stripe"' : "");
const jsonLd = (obj) => '<script type="application/ld+json">' + JSON.stringify(obj).replace(/</g, "\\u003c") + "<\/script>";

const org = {
  "@type": "Organization",
  "@id": SITE + "/#org",
  name: BRAND,
  url: SITE + "/",
  logo: SITE + "/og-image.png",
  description: "Lead lists tracking pending liquor license and permit applications (and newly issued licenses where that is what is available) across " + COVERAGE_LINE + " \u2014 clean lead lists for hospitality vendors.",
};

function mobileHeader(navItems, nav) {
  return '<a class="btn btn-primary mobile-sample" href="/free-sample/">Free sample</a>\n' +
    '<details class="mobile-menu"><summary aria-expanded="false" aria-controls="mobile-menu-links"><span class="menu-icon" aria-hidden="true"></span><span class="menu-open">Menu</span><span class="menu-close">Close</span></summary>\n' +
    '<nav class="mobile-menu-links" id="mobile-menu-links" aria-label="Mobile">\n' +
    navItems.filter(([h]) => h !== "/free-sample/").map(([h, t]) => '<a href="' + h + '"' + (nav === h ? ' aria-current="page"' : "") + ">" + t + "</a>").join("\n") +
    '\n<a href="/pricing/">Subscribe</a>\n<a href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a>\n</nav></details>\n';
}
function layout({ path: p, title, description, body, schemas = [], nav = p, noindex = false, scripts = [] }) {
  const url = SITE + p;
  if (!noindex) pages.push({ path: p, title, description });
  const navItems = [["/", "Home"], ["/states/", "States"], ["/free-sample/", "Get Free Sample List"], ["/pricing/", "Pricing"]];
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
"<title>" + esc(title) + "</title>\n" +
'<meta name="description" content="' + esc(description) + '">\n' +
'<link rel="canonical" href="' + url + '">\n' +
'<meta name="robots" content="' + (noindex ? "noindex,follow" : "index,follow,max-snippet:-1,max-image-preview:large") + '">\n' +
'<meta property="og:type" content="website">\n<meta property="og:site_name" content="' + esc(BRAND) + '">\n' +
'<meta property="og:title" content="' + esc(title) + '">\n<meta property="og:description" content="' + esc(description) + '">\n' +
'<meta property="og:url" content="' + url + '">\n<meta property="og:image" content="' + SITE + '/og-image.png">\n<meta property="og:locale" content="en_US">\n' +
'<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:title" content="' + esc(title) + '">\n<meta name="twitter:description" content="' + esc(description) + '">\n' +
'<meta name="theme-color" content="#14213d">\n<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n<link rel="stylesheet" href="' + asset("styles.css") + '">\n<link rel="alternate" type="text/plain" title="LLMs" href="/llms.txt">\n' +
schemas.map(jsonLd).join("\n") + '\n</head>\n<body>\n<a class="skip" href="#main">Skip to content</a>\n' +
'<header class="site"><div class="wrap nav">\n<a class="brand" href="/"><span class="mark">LP</span><span>' + esc(BRAND) + "<small>Pre-opening liquor license leads</small></span></a>\n" +
'<nav class="main" aria-label="Main">\n' + navItems.map(([h, t]) => '<a href="' + h + '"' + (nav === h ? ' aria-current="page"' : "") + ">" + t + "</a>").join("\n") +
'\n<a class="btn btn-outline" href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a>\n<a class="btn btn-primary" href="/pricing/">Subscribe</a>\n</nav>\n' + mobileHeader(navItems, nav) + '</div></header>\n<main id="main">\n' + body + "\n</main>\n" +
'<footer class="site"><div class="wrap">\n<div class="foot-grid">\n' +
"<div><h4>" + esc(BRAND) + "</h4><p>Daily-refreshed lists of pending liquor license and permit applications for hospitality vendors: POS, distributors, insurance, commercial kitchen equipment, merchant services, signage, and more.</p></div>\n" +
'<div><h4>States</h4><ul>\n' + STATES.map((st) => '<li><a href="' + statePath(st) + '">' + st.name + (isIssued(st) ? " (newly issued)" : isMixed(st) ? " (interim + newly issued)" : "") + "</a></li>").join("\n") +
'\n<li><a href="/states/">All states</a></li></ul></div>\n' +
'<div><h4>Product</h4><ul><li><a href="/pricing/">Pricing</a></li><li><a href="/free-sample/">Get Free Sample List</a></li><li><a href="/account/">Your account</a></li><li><a href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a></li><li><a href="/llms.txt">llms.txt</a></li><li><a href="/llms-full.txt">llms-full.txt</a></li></ul><h4>Guides</h4><ul>\n' + guideLinksHtml() + "\n</ul></div>\n" +
'<div><h4>Texas metros</h4><ul>\n' + STATES[0].metros.map((m) => '<li><a href="' + metroPath(STATES[0], m) + '">' + (openingSoonEnabled(STATES[0], m) ? "New restaurants and bars opening in " + esc(m.name) : esc(m.name) + " pending applications") + "</a></li>").join("\n") +
'\n<li><a href="/states/texas/">Texas statewide</a></li></ul></div>\n' +
"</div>\n<p class=\"legal\">" + esc(BRAND) + " is an independent data service and is not affiliated with, endorsed by, or operated by any government agency. Listings may contain errors or change as applications are reviewed. Some states include newly issued licenses rather than pending applications, and some combine a pending subset with newly issued licenses; every row is labeled by status and newly issued rows are never described as pending. Use lead data in compliance with applicable marketing, privacy, and anti-spam laws. &copy; " + new Date().getFullYear() + " " + esc(BRAND) + ". <a href=\"/terms/\">Terms of Service</a> &middot; <a href=\"/privacy/\">Privacy Policy</a></p>\n</div></footer>\n" +
'<script src="' + asset("lead-form.js") + '" defer><\/script>\n' + scripts.map((s) => '<script src="' + asset(s.replace(/^\//, "")) + '" defer><\/script>').join("\n") + "" + '<script src="' + asset("nav.js") + '" defer><\/script>' + "\n</body>\n</html>\n";
}

const faqSchema = (faqs) => ({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a.replace(/<[^>]+>/g, "") } })) });
const faqHtml = (faqs) => faqs.map(([q, a]) => "<details><summary>" + esc(q) + "</summary><p>" + a + "</p></details>").join("\n");
function breadcrumb(items) {
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + p })) };
}
const crumbsHtml = (items) => '<nav class="crumbs" aria-label="Breadcrumb">' + items.map(([n, p], i) => (i < items.length - 1 ? '<a href="' + p + '">' + esc(n) + "</a>" : "<span>" + esc(n) + "</span>")).join(" › ") + "</nav>";

function datasetSchema(name, description, p, count, area, st) {
  return {
    "@context": "https://schema.org", "@type": "Dataset", name, description, url: SITE + p,
    creator: { "@type": "Organization", "@id": SITE + "/#org", name: BRAND, url: SITE + "/" }, dateModified: DATA.generatedAt,
    spatialCoverage: { "@type": "Place", name: area },
    keywords: st ? [st.name + " liquor license", st.name + " " + (isIssued(st) ? "newly issued licenses" : "pending applications"), "pre-opening restaurant leads", "bar leads", "hospitality sales leads"]
      : ["liquor license leads", "pending liquor license applications", "pre-opening restaurant leads", "bar leads", "hospitality sales leads"],
    variableMeasured: ["Business name", "Permit type", "City", "County", "Application status", "Filing date (where available)"],
    size: fmt(count) + " " + (st ? nounFor(st) : "venues"), isAccessibleForFree: false,
  };
}
function productSchema(p) {
  const offer = (name, price, description, billingDuration = "P1M", unitText = "month") => ({
    "@type": "Offer", name, description, price: price.toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock", url: SITE + "/pricing/",
    priceSpecification: { "@type": "UnitPriceSpecification", price: price.toFixed(2), priceCurrency: "USD", billingDuration, unitText },
  });
  return {
    "@context": "https://schema.org", "@type": "Product",
    name: BRAND + " – Liquor License Application Leads",
    description: "CSV subscription listing pending liquor license applications (and newly issued licenses in issued-feed states) across " + NATIONAL_COVERAGE_LINE + ", with business name, street address, city, county, permit type, status, and date where available. Delivered by email: Single State weekly on Mondays; National daily only when there are new names.",
    brand: { "@type": "Brand", name: BRAND }, url: SITE + p, image: SITE + "/og-image.png", category: "B2B sales leads / business data", audience: { "@type": "BusinessAudience", audienceType: "Construction and build-out trades (general contractors, HVAC, plumbing, electrical, remodeling, design and architecture, landscaping, signage, kitchen equipment) and hospitality operations vendors (POS and payments, food and beverage distributors, commercial insurance, payroll, linen, pest control, music services) selling to new restaurants, bars, hotels, grocery and liquor stores, and event venues" },
    offers: [
      { "@type": "AggregateOffer", name: "Single State – annual (last year + next year included)", description: "Limited-time launch pricing. " + STATE_RANGE + " depending on the state (priced by venues tracked: " + STATE_PRICE_EXAMPLES + "). Any one of the " + STATE_COUNT + " covered states (" + COVERED_CODES.join(", ") + "). Full library queue included on day one (the state queue outside the last 30-day batch) plus daily new adds. Pricing could change at any time and will increase after launch.", priceCurrency: "USD", lowPrice: (PRICE_STATE_MIN * 12).toFixed(2), highPrice: (PRICE_STATE_MAX * 12).toFixed(2), offerCount: Object.keys(STATE_PRODUCTS).length, availability: "https://schema.org/InStock", url: SITE + "/pricing/" },
      { "@type": "AggregateOffer", name: "Single State – monthly", description: "Limited-time launch pricing. $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo depending on the state. Last month + current month for any one covered state; full library available as a one-time $" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " add-on by state. Pricing could change at any time and will increase after launch.", priceCurrency: "USD", lowPrice: PRICE_STATE_MONTHLY_MIN.toFixed(2), highPrice: PRICE_STATE_MONTHLY_MAX.toFixed(2), offerCount: Object.keys(STATE_PRODUCTS).length, availability: "https://schema.org/InStock", url: SITE + "/pricing/" },
      offer("National – annual (last year + next year included)", PRICE_NATIONAL_ANNUAL, "Limited-time launch pricing (annual is 50% below monthly). $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually. All covered states in one file, daily only on days with new names: " + NATIONAL_COVERAGE_LINE + " (" + COVERED_CODES.join(", ") + "). Full library queue included on day one (" + fmt(LIBRARY_RECORDS) + " extra venues); new states included at no extra charge as coverage expands. Pricing could change at any time and will increase after launch.", "P1Y", "year"),
      offer("National – monthly", PRICE_NATIONAL_MONTHLY, "Limited-time launch pricing, 50% early-supporter discount. Last month + current month across all covered states; full library available as a one-time $" + PRICE_LIBRARY_NATIONAL + " add-on. Pricing could change at any time and will increase after launch."),
    ],
  };
}

// --- Clean formatted CSV sample preview (used on pricing, free-sample, state & metro pages) ---
const DECODER_MAP = Object.fromEntries(STATES.map((x) => [x.code, new Map((x.decoder || []).map(([c, n]) => [String(c).toLowerCase(), n]))]));
function decodePermit(st, type) {
  const raw = String(type || "").trim();
  if (!raw) return { name: "–", code: "" };
  const parts = raw.split(/\s*\+\s*/).map((part) => {
    const hit = st && DECODER_MAP[st.code] && DECODER_MAP[st.code].get(part.toLowerCase());
    return hit ? { name: hit, code: hit.includes("(" + part + ")") ? "" : part } : { name: part, code: "" };
  });
  return { name: parts.map((x) => x.name).join(" + "), code: parts.map((x) => x.code).filter(Boolean).join(" + ") };
}
const cleanLabel = (v) => {
  let t = String(v || "").trim().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ");
  if (t && t === t.toUpperCase() && /[A-Z]{3,}/.test(t)) t = t.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return t || "–";
};
// Illustrative example contacts, same format/order as the downloadable enriched sample.
const EX_CONTACTS = [
  ["Jane Doe", "Owner-operator", "(555) 555-0100", "jane.doe@venue.example.com"],
  ["John Smith", "Managing member", "(555) 555-0101", "john.smith@venue.example.com"],
  ["Alex Rivera", "Owner", "(555) 555-0102", ""],
  ["Maria Garcia", "Owner / managing member", "", "maria.garcia@venue.example.com"],
  ["David Kim", "General manager", "(555) 555-0104", "david.kim@venue.example.com"],
];
const isCleanRow = (r) => r && r.name && !/not listed/i.test(r.name) && r.city && !/\d/.test(r.city) && r.city.length < 32 && !/unknown/i.test(r.area || "");
function previewEntries(st, rows, n = 5) {
  const seen = new Set();
  const pool = (rows || []).filter((r) => { const k = [r.name, r.permitType, r.city, r.status].join("|"); if (seen.has(k)) return false; seen.add(k); return true; });
  const score = (r) => (isCleanRow(r) ? 4 : 0) + (decodePermit(st, r.permitType).name !== String(r.permitType || "").trim() ? 2 : 0) +
    (r.date ? 1 : 0) + (r.area && r.area !== r.city ? 1 : 0) + (String(r.status || "").length <= 40 ? 1 : 0);
  return pool.map((row, i) => ({ row, i, s: score(row) })).sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, n).map(({ row }) => ({ st, row }));
}
const statePreviewRows = (st) => { const d = stateData(st); return [...(d.samples || []), ...Object.values(d.metros || {}).flatMap((m) => m.samples || [])]; };
function nationalPreviewEntries() {
  return ["TX", "NY", "FL", "OH", "NC"].flatMap((code) => {
    const st = STATES.find((x) => x.code === code);
    return st ? previewEntries(st, statePreviewRows(st), 1) : [];
  });
}
// Spreadsheet-style preview: lead columns + Contact Enrichment columns on every row.
function csvPreview(entries) {
  const body = entries.map(({ st, row: r }, i) => {
    const permit = decodePermit(st, r.permitType);
    const [name, role, phone, email] = EX_CONTACTS[i % EX_CONTACTS.length];
    const budget = budgetForPermit({ permitName: permit.name, permitType: r.permitType, status: r.status, feedKind: st.feedKind });
    return "<tr>" +
      '<td class="nw"><strong>' + esc(st.code) + "</strong></td>" +
      '<td class="nw">' + esc(r.date ? fmtDate(r.date) : "–") + "</td>" +
      "<td>" + esc(r.name) + "</td>" +
      "<td>" + esc(permit.name) + (permit.code && permit.code !== permit.name ? ' <span class="muted">(' + esc(permit.code) + ")</span>" : "") + "</td>" +
      '<td class="nw">' + esc(cleanLabel(r.city)) + "</td>" +
      "<td>" + esc(cleanLabel(r.status)) + "</td>" +
      '<td class="enrich nw"><strong>' + esc(budget.estProjectBudget) + "</strong></td>" +
      '<td class="enrich nw"><strong>' + esc(name) + "</strong></td>" +
      '<td class="enrich">' + esc(role) + "</td>" +
      '<td class="enrich nw">' + esc(phone || "–") + "</td>" +
      '<td class="enrich nw">' + esc(email || "–") + "</td></tr>";
  }).join("\n");
  return '<div class="table-wrap csv-preview" tabindex="0" role="region" aria-label="Sample CSV preview"><table>' +
    '<thead><tr class="group-row"><th colspan="6">Every plan — lead file</th><th colspan="5" class="enrich-head">+ Contact Enrichment add-on</th></tr>' +
    "<tr><th>State</th><th>Date</th><th>Business (masked in sample)</th><th>Permit type</th><th>City</th><th>Status</th>" +
    '<th class="enrich-head">Est. Project Budget</th><th class="enrich-head">Best Contact</th><th class="enrich-head">Role</th><th class="enrich-head">Phone</th><th class="enrich-head">Email</th></tr></thead>' +
    "<tbody>" + (body || '<tr><td colspan="11" class="muted">No sample rows available in the latest refresh.</td></tr>') + "</tbody></table></div>\n" +
    '<p class="muted small">Preview of the enriched file format. Business names are masked and street addresses withheld in public samples; subscriber files carry the full name, street address, ZIP, county, and one-click Google Search / Google Maps / State LLC lookup links on every row, plus Budget Basis, Budget Confidence, and contact confidence and evidence columns with Contact Enrichment. ' + BUDGET_CAVEAT + ' Sample contacts above are illustrative examples of the format (fictional names, 555 numbers, example emails); real enriched files carry researched decision-makers. The standard subscriber file is the same table without the gold columns; free sample CSVs include the budget columns so you can see the bands before you subscribe.</p>';
}
function sampleDownloads(code, label) {
  return '<p class="cta-row"><a class="btn btn-outline" href="/api/sample-csv?state=' + code + '" rel="nofollow" download>Download ' + esc(label) + ' sample CSV</a>' +
    '<a class="btn btn-primary" href="/api/sample-csv?state=' + code + '&enriched=1" rel="nofollow" download>Download enriched sample CSV</a></p>';
}
function samplePreviewSection(heading, entries, code, label, alt = true) {
  return '<section' + (alt ? ' class="alt"' : "") + ' id="csv-sample"><div class="wrap"><h2>' + esc(heading) + "</h2>" +
    "<p>Exactly what lands in your inbox — one clean row per new venue, plain-English permit types, and with Contact Enrichment, an estimated project-budget band for every venue plus the best-known decision-maker's name, phone, and/or email where one can be found.</p>" +
    csvPreview(entries) + sampleDownloads(code, label) + "</div></section>\n";
}

function typeBars(types, limit = 8) {
  const list = (types || []).slice(0, limit);
  const max = Math.max(1, ...list.map((t) => t.count));
  return '<div class="bars">' + list.map((t) => '<div class="bar"><span>' + esc(t.type) + '</span><div class="track"><div class="fill" style="width:' + Math.round((t.count / max) * 100) + '%"></div></div><b>' + fmt(t.count) + "</b></div>").join("\n") + "</div>";
}

function areaTable(st, d) {
  const rows = (d.topAreas || []).slice(0, 10);
  const metroFor = (area) => st.metros.find((m) => m.areas.some((a) => a.toLowerCase() === String(area).toLowerCase()));
  return '<div class="table-wrap"><table><thead><tr><th>' + esc(st.areaLabel) + "</th><th>" + esc(nounFor(st).replace(/^./, (c) => c.toUpperCase())) + '</th><th>Metro page</th></tr></thead><tbody>' +
    rows.map((a) => { const m = metroFor(a.name); return "<tr><td>" + esc(a.name) + "</td><td>" + fmt(a.count) + "</td><td>" + (m ? '<a href="' + metroPath(st, m) + '">' + esc(m.name) + " leads</a>" : "–") + "</td></tr>"; }).join("\n") +
    "</tbody></table></div>";
}

function decoderTable(st) {
  return '<div class="table-wrap"><table class="decoder"><thead><tr><th>Code / type</th><th>Permit name</th><th>What it usually means for vendors</th></tr></thead><tbody>' +
    st.decoder.map(([c, n, m]) => "<tr><td><span class=\"tag\">" + esc(c) + "</span></td><td>" + esc(n) + "</td><td>" + esc(m) + "</td></tr>").join("\n") +
    '</tbody></table></div>\n<p class="muted small">Descriptions are plain-English summaries by ' + esc(BRAND) + ".</p>";
}

const LOOKUP_COPY = "Each row also includes three one-click lookup links: a Google Search link for the business name and city, a Google Maps link for the business and street address, and a State LLC / Entity Lookup link for the legal entity's state business registry, to help find the owner.";
function csvColumnsSection() {
  const groups = [
    ["The lead", [["State", "Two-letter state code"], ["Business / Legal Name", "Legal entity name on the filing"], ["DBA / Trade Name", "Where listed separately"], ["Permit Type", "Plain-English type (code included)"], ["Status", "Application or license status"], ["Feed Type", "Pending, new, or newly issued"], ["Date", "Filing / status / issue date where available"]]],
    ["The location", [["Street Address", "Premises address"], ["City", "Premises city"], ["County / Area", "County or local area"], ["ZIP", "Where available"], ["Phone", "Where available"], ["Record ID", "Record or license number"]]],
    ["One-click lookups", [["google_search_url", "Google Search for the business"], ["google_maps_url", "Google Maps for the address"], ["entity_lookup_url", "State LLC / entity registry"]]],
    ["Contact Enrichment add-on", [["Est. Project Budget", "Estimated band: <$100k to $2M+ (also in free samples)"], ["Budget Basis", "Why that band, in plain English"], ["Budget Confidence", "High / Medium / Low"], ["Best Contact", "Best-known decision-maker name"], ["Contact Role", "Owner, managing member, F&B director…"], ["Contact Phone", "Where found"], ["Contact Email", "Where found; verification noted in evidence"], ["Contact Confidence", "Match confidence rating"], ["Contact Evidence", "Registry, legal notice, announcement…"]]],
  ];
  return '<section class="alt" id="csv-columns"><div class="wrap"><h2>What\'s in each CSV</h2><p>' + LOOKUP_COPY + ' Paid files include every column below (gold group with the Contact Enrichment add-on). Free sample CSVs use the same format with business names masked and street addresses withheld, and include the budget columns. ' + BUDGET_CAVEAT + '</p><div class="col-groups">' +
    groups.map(([title, cols], gi) => '<div class="col-group' + (gi === 3 ? " enrich-group" : "") + '"><h3>' + esc(title) + "</h3><ul>" +
      cols.map(([c, d]) => "<li><code>" + esc(c) + "</code><span>" + esc(d) + "</span></li>").join("") + "</ul></div>").join("") +
    "</div></div></section>\n";
}

const VENDORS = [["pos", "POS systems"], ["insurance", "Commercial insurance"], ["distributor", "Beverage distributor"], ["kitchen", "Kitchen / hood equipment"], ["merchant", "Merchant services"], ["other", "Other"]];

function leadForm({ st, m, id = "lead-form", heading, sub }) {
  const place = m ? m.name : st ? st.name : "";
  
  const h = heading || (m ? "Sample Local List" + (place ? ": " + place : "") : "Get Free Sample List");
  const s = sub || ("Free, no credit card. We'll email a clean, deduplicated sample list of upcoming " + (place ? place + " " : "local ") + "openings" + (st && isIssued(st) ? " (newly licensed venues)" : "") + ", with plain-English license types included.");
  const stateSel = '<label>State<select name="state" required><option value="">Choose a state…</option>' +
    STATES.map((x) => '<option value="' + x.code + '"' + (st && st.code === x.code ? " selected" : "") + ">" + esc(x.name) + (isIssued(x) ? " (newly issued)" : isMixed(x) ? " (interim + newly issued)" : "") + "</option>").join("") +
    '<option value="ALL">All ' + STATE_COUNT + ' states</option></select></label>';
  const metroSel = '<label>Metro / county<select name="metro"><option value="statewide"' + (!m ? " selected" : "") + ">Entire state</option>" +
    ALL_METROS.map(({ st: x, m: mm }) => '<option value="' + mm.slug + '" data-state="' + x.code + '"' + (m && st && m.slug === mm.slug && st.code === x.code ? " selected" : "") + ">" + esc(mm.label) + " (" + esc(x.code) + ")</option>").join("") +
    "</select></label>";
  return '<section class="lead-magnet" id="' + id + '"><div class="lm-copy"><div class="eyebrow">' + (m ? "Sample Local List" : "Get Free Sample List") + '</div><h2>' + esc(h) + "</h2><p>" + esc(s) + "</p></div>\n" +
    '<form class="lm-form" data-sample-form action="/api/sample-lead" method="post" novalidate' + (st ? ' data-state="' + st.code + '"' : "") + ">\n" +
    '<label>Work email<input type="email" name="email" autocomplete="email" required placeholder="you@company.com"></label>\n' +
    stateSel + "\n" + metroSel + "\n" +
    '<label>Your business<select name="vendor_type"><option value="">Choose…</option>' + VENDORS.map(([v, l]) => '<option value="' + v + '">' + esc(l) + "</option>").join("") + "</select></label>\n" +
    '<div class="hp" aria-hidden="true"><label>Company website<input type="text" name="company_website" tabindex="-1" autocomplete="off"></label></div>\n' +
    '<input type="hidden" name="source_page" value="">\n' +
    '<button class="btn btn-primary" type="submit">' + (m ? "Get my Sample Local List" : "Get Free Sample List") + '</button>\n' +
    '<p class="form-status" role="status" aria-live="polite"></p>\n' +
    '<p class="muted small">By requesting a sample you agree to receive the sample email. We never sell your email.</p>\n</form></section>';
}

const LIVE_STATE_CODES = STATES.map((st) => st.code);
const STATE_LIST = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO", "FL", "OH", "NC", "AZ", "IL", "MI", "TN", "NJ"].filter((c) => LIVE_STATE_CODES.includes(c)).join(", ");
const NATIONAL_NOTE = "*National covers " + NATIONAL_COVERAGE_LINE + ": " + STATE_LIST + ". New states are included at no extra charge as coverage expands.";
// Launch pricing framing: no end date, no future-price anchor, no price-lock promise.
const LAUNCH_LINE = "Limited-time launch pricing \u2014 an early supporter deal. Pricing is only good for a limited time and could change at any time. After launch, pricing will increase.";
const LAUNCH_FAQ = ["Is this launch pricing?",
  "Yes \u2014 limited-time launch pricing, an early supporter deal. Annual billing carries the deepest discount (Single State " + STATE_RANGE + " by state; National $" + PRICE_NATIONAL.toFixed(2) + "/mo billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr, 50% below monthly) and includes last year + next year. Monthly billing is $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo by state and $" + PRICE_NATIONAL_MONTHLY + "/mo national for last month + current month. Pricing is only good for a limited time and could change at any time for new signups; after launch, pricing will increase."];
const launchBanner = () => '<div class="launch-banner"><strong>Launch pricing \u2014 limited time</strong><span>' + LAUNCH_LINE + '</span></div>';
const launchBadge = '<div class="launch-badge">Launch pricing \u2014 limited time</div>';

// Per-lead economics, computed from the latest sync (never hardcoded).
// newLast30 is a floor: states that publish no filing date (newLast30 = 0)
// contribute new filings that are not counted yet.
const approxCount = (n) => "~" + fmt(n >= 1000 ? Math.round(n / 100) * 100 : Math.round(n / 10) * 10);
const perLead = (price, count) => {
  if (!count) return "";
  const cents = (price * 100) / count;
  return cents < 10 ? "\u2248" + cents.toFixed(1) + "\u00a2" : cents < 100 ? "\u2248" + Math.round(cents) + "\u00a2" : "\u2248$" + (cents / 100).toFixed(2);
};
const NAT_NEW30 = N.newLast30 || 0;
const NAT_PER_LEAD = perLead(PRICE_NATIONAL, NAT_NEW30); // annual per-month equivalent
const NAT_PER_LEAD_MONTHLY = perLead(PRICE_NATIONAL_MONTHLY, NAT_NEW30 * 2); // last + current month
const UNDATED_STATES = STATES.filter((st) => !(stateData(st).newLast30 > 0)).map((st) => st.code);
const TOP_NEW_STATES = STATES
  .map((st) => ({ code: st.code, new30: stateData(st).newLast30 || 0 }))
  .filter((x) => x.new30 > 0)
  .sort((a, b) => b.new30 - a.new30)
  .slice(0, 3);
const stateEconExamples = TOP_NEW_STATES
  .map((x) => x.code + " " + approxCount(x.new30) + " new/mo*")
  .join(" \u00b7 ");
function leadCostComparison() {
  return '<div class="lead-compare"><h3>Premium, optimally targeted leads \u2014 at launch pricing</h3>' +
    '<p>Other channels charge <strong>$70\u2013$150/lead</strong>. Ours: <strong>' + NAT_FIRST_YEAR_PER_LEAD + '/lead in year one</strong> on annual (' + NAT_PER_LEAD_MONTHLY + ' monthly) \u2014 2,000\u20134,500x less. <strong>If you seriously serve these customers, this price is impossible to say no to.</strong> The low price is a limited-time launch deal, not a reflection of lead quality.</p>' +
    '<table class="compare-table"><tbody>' +
    '<tr><td>Bought leads / Google Ads</td><td><strong>$70\u2013$150/lead</strong></td></tr>' +
    '<tr class="ours"><td>' + esc(BRAND) + ' National \u2014 annual</td><td><strong>' + NAT_FIRST_YEAR_PER_LEAD + '/lead</strong> year one, last year + next year</td></tr>' +
    '<tr class="ours"><td>' + esc(BRAND) + ' National \u2014 monthly</td><td><strong>' + NAT_PER_LEAD_MONTHLY + '/lead</strong> first file, last + current month</td></tr>' +
    "</tbody></table>" +
    '<p class="muted small">Benchmarks: WordStream Google Ads 2025; typical bought-lead pricing.</p>' +
    '<details class="calc-details"><summary>How we calculate this</summary>' +
    '<p>' + BREAKOUT_LINE + '. Annual includes last year on day one plus next year; monthly covers last month + current month (full library, last year, one-time $' + PRICE_LIBRARY_NATIONAL + ').</p>' +
    '<p>National annual, year one: $' + fmt(PRICE_NATIONAL_ANNUAL) + ' \u00f7 (' + fmt(TOTAL_RECORDS) + ' last-year venues day one + ~' + fmt(NEW30) + ' new/mo* \u00d7 12 \u2248 ' + approxLeads(NAT_FIRST_YEAR_LEADS).slice(1) + ' leads) = ' + NAT_FIRST_YEAR_PER_LEAD + '/lead. Monthly first file: ' + NAT_PER_LEAD_MONTHLY + '/lead ($' + PRICE_NATIONAL_MONTHLY + ' \u00f7 ~' + fmt(NAT_NEW30 * 2) + ' last + current month).</p>' +
    '<p>Texas example: $' + fmt(TX_PRICING.annual * 12) + '/yr \u00f7 (' + fmt((DATA.states.TX || {}).count || 0) + ' last-year day one + ~' + fmt(TX_NEW30) + '/mo* \u00d7 12) = ' + TX_FIRST_YEAR_PER_LEAD + '/lead in year one, vs ' + TX_MONTHLY_PER_LEAD + ' monthly first file (last + current month). New-lead counts are a floor \u2014 ' + UNDATED_STATES.join(", ") + ' publish no filing dates, so their new filings aren\u2019t counted yet.</p>' +
    '<p class="muted small">* ' + RENEWAL_FOOTNOTE + '</p>' +
    "</details></div>";
}

function pricingDetailStrip(ref) {
  return '<div class="pricing-detail">' +
    '<div><strong>~' + fmt(NEW30) + ' new leads/mo*</strong><span>Monthly: last + current month. Annual: last year (' + fmt(TOTAL_RECORDS) + ' venues) + next year.</span></div>' +
    '<div><strong>' + NAT_FIRST_YEAR_PER_LEAD + '/lead in year one</strong><span>National annual, last year included. Monthly first file: ' + NAT_MONTHLY_PER_LEAD + '/lead.</span></div>' +
    '<div><strong>' + NATIONAL_COVERAGE_LINE + '</strong><span>New states included at no extra charge.</span></div>' +
    '<p class="pricing-launch">Limited-time launch pricing \u2014 will increase after launch. State prices scale with venues tracked, from $' + PRICE_STATE_MIN + '/mo.</p>' + newLeadsFootnoteHtml + '<p class="muted small new-leads-footnote">' + ENRICH_EXPECTATIONS + '</p></div>';
}
// Two plans (Single State, National) x two billing intervals, Stripe
// pricing-table simplicity: one card element each, JS (lead-form.js) swaps
// price / billed line / add-on / CTA on toggle + state selection. No-JS
// default is the annual view; the unselected State CTA links to /states/.
// Short agreement note shown next to subscribe / checkout buttons.
const termsNote = (extra = "") => '<p class="muted small terms-note' + extra + '">By subscribing you agree to the <a href="/terms/">Terms of Service</a>. Plans renew automatically until canceled. See our <a href="/privacy/">Privacy Policy</a>.</p>';
function pricingCards(ref) {
  const st = ref ? STATES.find((x) => x.code === ref) : null;
  const pricing = st ? pricingForState(st.code) : null;
  const toggle = '<div class="billing-toggle" role="group" aria-label="Billing interval"><span class="toggle-thumb" aria-hidden="true"></span>' +
    '<input type="radio" name="billing" id="billing-annual" value="annual" checked><label for="billing-annual">Annual</label>' +
    '<input type="radio" name="billing" id="billing-monthly" value="monthly"><label for="billing-monthly">Monthly</label></div>';
  const savePct = (a, m) => Math.round((1 - a / m) * 100);
  const STATE_SAVE_MAX = Math.max(...STATE_PRICING_LIST.map((x) => savePct(x.annual, x.monthly)));
  const stateSaveBadge = pricing ? "Save " + savePct(pricing.annual, pricing.monthly) + "%" : "Save up to " + STATE_SAVE_MAX + "%";
  const selector = st ? "" :
    '<select class="state-price-select" aria-label="Select your state">' +
    '<option value="">Select your state</option>' +
    STATES.map((x) => { const p = pricingForState(x.code); return '<option value="' + x.code + '" data-annual="' + p.annual + '" data-monthly="' + p.monthly + '" data-library="' + p.library + '" data-library-venues="' + libraryRecordsFor(x.code) + '" data-link-annual="' + esc(checkout("state", x.code, "annual")) + '" data-link-monthly="' + esc(checkout("state", x.code, "monthly")) + '">' + esc(x.name) + "</option>"; }).join("") +
    "</select>";
  const stateDataAttrs = ' data-plan-card="state" data-min-annual="' + PRICE_STATE_MIN + '" data-min-monthly="' + PRICE_STATE_MONTHLY_MIN +
    '" data-enrich-annual="' + PRICE_ENRICH_STATE_ANNUAL + '" data-enrich-monthly="' + PRICE_ENRICH_STATE + '"' +
    ' data-save-max="' + STATE_SAVE_MAX + '"' + (pricing ? ' data-annual="' + pricing.annual + '" data-monthly="' + pricing.monthly + '" data-library="' + pricing.library + '" data-library-venues="' + libraryRecordsFor(ref) + '" data-state-name="' + esc(st.name) +
      '" data-link-annual="' + esc(checkout("state", ref, "annual")) + '" data-link-monthly="' + esc(checkout("state", ref, "monthly")) + '"' : "");
  const stateCtaHref = pricing ? checkout("state", ref, "annual") : "/states/";
  const stateCard =
    '<div class="price plan-state"' + stateDataAttrs + '><div class="plan-head"><h3>Single State</h3><span class="save-badge">' + stateSaveBadge + "</span></div>" +
    '<p class="plan-desc">' + (st ? "For vendors selling in " + esc(st.name) + "." : "For vendors selling in one state.") + "</p>" +
    '<div class="amt"><span class="amt-value">' + (pricing ? "$" + pricing.annual : "from $" + PRICE_STATE_MIN) + "</span><small>/mo</small></div>" +
    '<p class="billed">' + (pricing ? "billed annually ($" + fmt(pricing.annual * 12) + "/yr)" : "billed annually") + "</p>" + selector +
    '<ul class="plan-features"><li>' + (st ? esc(st.name) + " — " + fmt(stateData(st).count) + " venues tracked" : "Any one of " + STATE_COUNT + " states") + '</li>' +
    '<li>Weekly CSV by email (Mondays)</li><li class="library-feature">' + (st && libraryRecordsFor(st.code) > 0 ? "Last year included \u2014 " + fmt(stateData(st).count) + " " + esc(st.name) + " venues day one, plus next year" : "Last year + next year included") + '</li><li>Names, addresses &amp; lookup links</li></ul>' +
    '<p class="addon-line">Contact Enrichment: +$' + fmt(PRICE_ENRICH_STATE_ANNUAL) + '/yr at checkout</p>' +
    '<a class="btn btn-primary plan-cta' + (pricing ? "" : " is-disabled") + '" href="' + esc(stateCtaHref) + '"' + checkoutAttrs(stateCtaHref) + ">" + (pricing ? "Subscribe" : "Select a state") + "</a>" +
    '<p class="plan-note">Secure checkout \u00b7 card or ACH \u00b7 cancel anytime</p>' + termsNote() + '</div>\n';
  const natDataAttrs = ' data-plan-card="national" data-annual="' + PRICE_NATIONAL + '" data-monthly="' + PRICE_NATIONAL_MONTHLY +
    '" data-library="' + PRICE_LIBRARY_NATIONAL + '" data-library-venues="' + LIBRARY_RECORDS + '" data-enrich-annual="' + PRICE_ENRICH_NATIONAL_ANNUAL + '" data-enrich-monthly="' + PRICE_ENRICH_NATIONAL +
    '" data-link-annual="' + esc(checkout("national", null, "annual")) + '" data-link-monthly="' + esc(checkout("national", null, "monthly")) + '"';
  const natCard =
    '<div class="price national featured"' + natDataAttrs + '><div class="plan-head"><h3>National</h3><span class="plan-tags"><span class="save-badge">Save ' + savePct(PRICE_NATIONAL, PRICE_NATIONAL_MONTHLY) + '%</span><span class="plan-tag">Best value</span></span></div>' +
    '<p class="plan-desc">For vendors selling nationally.</p>' +
    '<div class="amt"><span class="amt-value">$' + PRICE_NATIONAL.toFixed(2) + "</span><small>/mo</small></div>" +
    '<p class="billed">billed annually ($' + fmt(PRICE_NATIONAL_ANNUAL) + "/yr)</p>" +
    (st ? "" : '<div class="plan-spacer" aria-hidden="true"></div>') +
    '<ul class="plan-features"><li>All ' + STATE_COUNT + ' states \u00b7 ' + METRO_COUNT + ' metros, one file</li>' +
    '<li>' + approxCount(NAT_NEW30) + ' new leads/mo*</li><li class="library-feature">Last year included \u2014 ' + fmt(TOTAL_RECORDS) + ' venues day one, plus next year</li><li>Daily CSV by email (new names only)</li></ul>' +
    '<p class="addon-line">Contact Enrichment: +$' + fmt(PRICE_ENRICH_NATIONAL_ANNUAL) + '/yr at checkout</p>' +
    '<a class="btn btn-primary plan-cta" href="' + esc(checkout("national", null, "annual")) + '"' + checkoutAttrs(checkout("national", null, "annual")) + ">Subscribe</a>" +
    '<p class="plan-note">Secure checkout \u00b7 card or ACH \u00b7 cancel anytime</p>' + termsNote() + '</div>\n';
  return '<div class="pricing-wrap">' + toggle + '<div class="price-grid">\n' + stateCard + natCard +
    "</div>" + pricingDetailStrip(ref) + "</div>" + leadCostComparison();
}
function stateCards(filter = true) {
  const cards = STATES.map((st) => {
    const d = stateData(st);
    return '<a class="metro state-card" data-kind="' + st.feedKind + '" data-name="' + esc(st.name.toLowerCase()) + '" href="' + statePath(st) + '"><div class="badges">' + kindBadge(st) + (d.refreshStatus === "stale" ? '<span class="badge">Last good refresh</span>' : "") + '</div><div class="n">' + fmt(d.count) + '</div><div class="t">' + esc(st.name) + '</div><div class="s">' + esc(nounFor(st)) + " · " + st.metros.length + (st.metros.length === 1 ? " metro page" : " metro pages") + "</div></a>";
  }).join("\n");
  const controls = filter ? '<div class="filters" id="state-filter"><label>Filter states<input type="search" id="state-q" placeholder="e.g. California"></label><div class="seg" role="group" aria-label="Feed type"><button type="button" data-kind="all" aria-pressed="true">All ' + STATE_COUNT + '</button><button type="button" data-kind="pending" aria-pressed="false">Pending (' + PENDING_STATE_COUNT + ')</button><button type="button" data-kind="newly-issued" aria-pressed="false">Newly issued (' + ISSUED_STATE_COUNT + ')</button></div></div>' : "";
  return controls + '<div class="metro-grid" id="state-cards">\n' + cards + "\n</div>";
}

function metroCards(st) {
  return '<div class="metro-grid">\n' + st.metros.map((m) => { const d = metroData(st, m); return '<a class="metro" href="' + metroPath(st, m) + '"><div class="n">' + fmt(d.count) + '</div><div class="t">' + esc(m.label) + '</div><div class="s">' + esc(nounFor(st)) + "</div></a>"; }).join("\n") + "\n</div>";
}

const freshness = (st, d) => d.freshestDate ? "newest filing dated " + fmtDate(d.freshestDate) : "synced " + genDate;

// ---------------- Home ----------------
function homePage() {
  const faqs = [
    ["What is " + BRAND + "?", BRAND + " tracks pending liquor license and permit applications across " + STATE_COUNT + " states and turns them into clean lead lists for hospitality vendors. Coverage today: " + PENDING_STATE_NAMES + " pending applications, mixed pending-plus-issued feeds for Arizona, Illinois (Chicago), and Michigan, and newly issued licenses for " + ISSUED_STATE_NAMES + "."],
    ["Why are some states labeled newly issued, and what are the mixed states?", "Colorado, Missouri, Florida, Tennessee, and New Jersey are newly-issued feeds; they list recently approved or newly issued licenses (New Jersey also surfaces new-operator transfers), labeled newly issued everywhere. Arizona, Illinois (Chicago), and Michigan combine a pending subset (interim permits, Chicago applications, conditional licenses) with newly issued venue licenses, each labeled by status."],
    ["What do you do to the data before delivery?", "We normalize permit codes into plain English, filter out renewals, add-on certificates, and one-time event permits, deduplicate venues, label every row by status (pending, newly issued, transfer), and deliver one clean CSV (Single State weekly Mondays; National daily only with new names) with a what\u2019s-new view across all " + STATE_COUNT + " states."],
    SOURCE_FAQ,
    ["Who buys liquor permit leads?", "First, the build-out trades: general contractors, HVAC, plumbing, electrical, remodeling, design and architecture firms, landscaping, signage, and kitchen equipment dealers — the vendors hired while a venue is being built. Then operations vendors: POS and payments reps, food and beverage distributors, commercial insurance brokers, payroll, linen, pest control, and music services. Sell in one state? Take the Single State plan. Sell across state lines? National covers all " + STATE_COUNT + " states in one file, daily only on days with new names."],
    ["How much does it cost?", "Two plans at limited-time launch pricing. Annual billing (paid upfront, last year + next year included): Single State " + STATE_RANGE + " by state (priced by venues tracked) for any one of the " + STATE_COUNT + " live states; National $" + PRICE_NATIONAL.toFixed(2) + "/mo billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr for all " + STATE_COUNT + ". Monthly billing (last month + current month): $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo by state, $" + PRICE_NATIONAL_MONTHLY + "/mo national, with the full library (last year) as a one-time add-on. Pricing could change at any time and will increase after launch."],
    LAUNCH_FAQ,
    BUDGET_FAQ,
    ["What does Contact Enrichment actually return?", "An estimated project-budget band for every venue, plus best-known decision-maker name, role, phone and/or email, with confidence and evidence, researched for every new lead. " + ENRICH_EXPECTATIONS],
    STATE_PRICE_FAQ,
    ...LIBRARY_FAQS,
    WHY_NOT_ALL_50_FAQ,
    ["Can I see a sample first?", 'Yes. Use <a href="/free-sample/">Get Free Sample List</a> to receive a clean, deduplicated sample list of upcoming local openings for any state or metro, with plain-English license types included.'],
    ["How often will I get email?", "Data refreshes every day at about 8:15 a.m. Eastern. Single State plans get a weekly digest every Monday with the full window file and new-this-week names tagged; National gets a daily update only on days with new names — never a daily email with nothing new. Your first (welcome) file comes right after checkout regardless. Change cadence anytime on your account page."],
    ["How often is the data updated?", "The site and subscriber files refresh every day at about 8:15 a.m. Eastern. If a state's data is temporarily unavailable, its last-known-good counts stay up until it recovers."],
  ];
  const body = '<section class="hero home-hero"><div class="wrap home-hero-inner">\n' +
    "<h1>New liquor license applications and pre-opening restaurant leads</h1>\n" +
    '<p class="lead">Reach new restaurants, bars, and stores before they open and choose their vendors.</p>\n' +
    '<div class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get a free sample — no login</a><a class="btn btn-outline" href="/pricing/">See pricing</a></div>\n' +
    '</div></section>\n\n' +
    '<section class="home-overview"><div class="wrap hero-grid"><div>\n<h2>Reach new venues while they are still choosing vendors</h2>\n' +
    '<p>Pre-vetted, highly targeted leads: daily-refreshed lists of pending liquor license applications — hotels, restaurants, bars, grocery and liquor stores, and event venues that have committed to a location but not yet to their vendors.</p><p>Licensing is the longest-lead permit in an opening, so these operators surface months before doors open (6–9+ months in slower markets like NY, CA, and PA), while build-out budgets are still being allocated and long-lead contracts can still be won on best terms.</p><p>These operators have budget and willingness to spend, opening in the next 1\u20139 months \u2014 there is no more qualified lead than that.</p><p>Launch pricing will increase; the low price is an early-supporter deal, not a reflection of lead quality.</p><p><strong>' + fmt(TOTAL_RECORDS) + ' venues in the process of opening right now</strong> \u2014 <strong>' + fmt(NEW30) + ' new in the last 30 days (' + NEW30_PCT + '% current month)</strong> plus a <strong>' + fmt(LIBRARY_RECORDS) + '-venue full library (last year) (' + LIBRARY_PCT + '%)</strong> of open applications and newly issued licenses.</p>\n' +
    '<p class="coverage-line">Most of the US market where new venues open, in one file.</p>\n' +
    '<p class="muted">We clean and label new venues every day and deliver them in one consistent file, ready for your sales team. At launch pricing, it\u2019s an easy yes.</p>\n' +
    '<p><a href="/pricing/">Single State from $' + PRICE_STATE_MIN + '/mo · National $' + PRICE_NATIONAL.toFixed(2) + '/mo billed annually</a></p>\n<p class="muted">Free sample by state, metro, and vendor category. No credit card. Paid files arrive by email — Single State weekly Mondays, National daily only with new names; annual plans include last year + next year, monthly plans cover last month + current month. Cancel anytime. <strong>Limited-time launch pricing \u2014 could change at any time; after launch, pricing will increase.</strong></p>\n' +
    '</div>\n' +
    '<aside class="stat-card" aria-label="Live national counts"><div class="big">' + fmt(TOTAL_RECORDS) + '</div><div class="lbl">venues opening or just opened</div>\n<div class="mini-stats">\n' +
    "<div><b>" + fmt(NEW30) + "</b><span>new last 30 days (" + NEW30_PCT + "% current month)</span></div>\n<div><b>" + fmt(LIBRARY_RECORDS) + "</b><span>full library (last year) (" + LIBRARY_PCT + "%)</span></div>\n" +
    "<div><b>" + fmt(N.pendingTotal) + "</b><span>open applications</span></div>\n<div><b>" + fmt(N.newlyIssuedTotal) + "</b><span>newly issued licenses</span></div>\n</div>\n" +
    '<p class="src">Synced ' + esc(genDate) + ".</p></aside>\n" +
    '</div></section>\n\n' +
    '<section class="alt" id="states"><div class="wrap"><div class="section-head"><h2>Live counts by state</h2><p class="muted">Pending application states are labeled separately from newly issued license states. Pick a state to see top counties and metros, the permit-type decoder, and redacted samples.</p></div>\n' +
    stateCards(true) + '\n<p class="muted"><a href="/states/">Browse the full state directory →</a></p></div></section>\n\n' +
    '<section><div class="wrap"><div class="section-head"><h2>Who this is for</h2><p class="muted">A new bar or restaurant buys almost everything before it opens — standalone or in a shopping center. If you sell into the build-out or the operation, these filings are your earliest pipeline.</p></div><div class="grid-2">\n' +
    '<div class="card"><h3>Build-out &amp; infrastructure trades</h3><p>General contractors &amp; construction services · HVAC · plumbing · electrical · remodeling · design &amp; architecture · landscaping · signage · kitchen &amp; hood equipment · refrigeration · flooring · security &amp; electronics</p><p class="muted">Hired first, while budgets are being allocated. <a href="/for-construction-trades/">Leads for construction &amp; trades →</a></p></div>\n' +
    '<div class="card"><h3>Operations vendors</h3><p>POS &amp; payments · food &amp; beverage distributors · liquor-liability &amp; commercial insurance · payroll · linen · pest control · music &amp; entertainment · merchant services</p><p class="muted">Chosen before opening day, rarely switched after.</p></div>\n' +
    '</div><p class="muted"><strong>Sell in one state?</strong> Single State plan, priced for your territory. <strong>Sell across state lines?</strong> National — all ' + STATE_COUNT + ' states in one file, best value per lead.</p></div></section>\n\n' +
    '<section class="alt"><div class="wrap"><div class="section-head"><h2>Premium, optimally targeted leads — at rock-bottom launch pricing</h2><p class="muted">The best-timed leads in hospitality: new venues with budget to spend, before vendors are chosen. Other channels charge $70\u2013$150 a lead for far less targeted lists. Ours cost pennies \u2014 not because they are cheap leads, but because launch pricing is an early-supporter deal that will increase.</p><p><strong>If you are a serious business serving these customers, this is impossible to say no to.</strong></p></div><div class="grid-3">\n' +
    '<div class="card"><h3>' + NAT_FIRST_YEAR_PER_LEAD + ' a lead, National annual</h3><p>$' + fmt(PRICE_NATIONAL_ANNUAL) + '/yr for ' + fmt(TOTAL_RECORDS) + ' venues day one (last year) plus ~' + fmt(NEW30) + ' new leads a month* for the next year \u2014 about ' + approxLeads(NAT_FIRST_YEAR_LEADS).slice(1) + ' leads in year one. That is ' + NAT_FIRST_YEAR_PER_LEAD + ' a lead, vs $70\u2013$150 elsewhere: over 2,000x less.</p></div>\n' +
    '<div class="card"><h3>' + NAT_MONTHLY_PER_LEAD + ' a lead, National monthly</h3><p>$' + PRICE_NATIONAL_MONTHLY + '/mo covers last month + current month \u2014 about ' + fmt(NEW30 * 2) + ' venues in your first file, refreshed daily. Single State is the same math in your territory: Texas works out to ' + TX_FIRST_YEAR_PER_LEAD + ' a lead in year one on annual, ' + TX_MONTHLY_PER_LEAD + ' monthly.</p></div>\n' +
    '<div class="card"><h3>Real budgets behind every lead</h3><p>These are hotels, restaurants, bars, grocery and liquor stores, and event venues in the process of opening \u2014 an estimated median $300k\u2013$750k project behind the typical lead, with over half at $300k+. One early conversation can pay for years of the subscription. Premium leads, rock-bottom price \u2014 for now.</p></div>\n' +
    '</div><p class="muted small">* ' + NEW_LEADS_FOOTNOTE + ' ' + RENEWAL_FOOTNOTE + ' Project budgets are planning estimates by venue type, not disclosed budgets.</p></div></section>\n\n<section id="pricing"><div class="wrap"><div class="section-head"><h2>Simple pricing</h2><p class="muted">Annual: last year + next year. Monthly: last month + current month.</p></div>\n' + pricingCards() + '</div></section>\n\n' +
    '<section><div class="wrap">' + leadForm({ id: "home-sample", heading: "Get Free Sample List", sub: "Pick your state, metro, and business type. We'll email a clean, deduplicated sample list of upcoming local openings, with plain-English license types included." }) + "</div></section>\n\n" +
    '<section><div class="wrap"><div class="section-head"><h2>Guides: reach new venues before they open</h2><p class="muted">How hospitality sales teams use pending liquor license filings, and the one-click lookup links in every row, to find new restaurants and bars months before opening — while budgets and vendor decisions are still open.</p></div><div class="grid-2">' + GUIDE_PAGES.map((g) => '<div class="card"><h3><a href="' + g.path + '">' + g.label + "</a></h3></div>").join("") + '</div><p class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">See pricing</a></p></div></section>\n\n' +
    '<section class="alt"><div class="wrap"><div class="section-head"><h2>Frequently asked questions</h2></div>\n' + faqHtml(faqs) + "</div></section>";
  return layout({
    path: "/", title: BRAND + " – Pre-opening Liquor License Leads",
    description: "Pre-opening liquor license leads: daily-refreshed lists of new restaurants, bars, hotels and stores before they open. Get a free sample list.",
    body, schemas: [{ "@context": "https://schema.org", ...org }, datasetSchema(BRAND + " national liquor permit leads", "Daily counts of pending liquor license applications and newly issued licenses across " + STATE_COUNT + " states.", "/", N.allTotal, "United States"), faqSchema(faqs), productSchema("/")],
    scripts: ["/states.js"],
  });
}

// ---------------- States directory ----------------
function statesIndexPage() {
  const faqs = [
    ["Which states does " + BRAND + " cover?", STATES.map((s) => s.name).join(", ") + ". Colorado, Missouri, Florida, Tennessee, and New Jersey are newly issued license feeds; Arizona, Illinois (Chicago), and Michigan combine a pending subset with newly issued licenses."],
    ["How do I get leads for one metro?", "Open a state page and choose a metro, or use Get Free Sample List to request a free local sample list."],
  ];
  const rows = STATES.map((st) => { const d = stateData(st); return "<tr><td><a href=\"" + statePath(st) + "\">" + esc(st.name) + "</a></td><td>" + kindBadge(st) + "</td><td>" + fmt(d.count) + "</td><td>" + st.metros.map((m) => '<a href="' + metroPath(st, m) + '">' + esc(m.name) + "</a>").join(", ") + "</td></tr>"; }).join("\n");
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"]]) + "<h1>Liquor license leads by state</h1><p class=\"lead\">Live counts across " + N.statesCovered + " states: " + fmt(N.pendingTotal) + " pending applications in " + PENDING_STATE_COUNT + " states (including mixed-feed pending subsets) and " + fmt(N.newlyIssuedTotal) + " newly issued licenses across the issued and mixed states. Synced " + esc(genDate) + ".</p></div></section>\n" +
    '<section><div class="wrap">' + stateCards(true) + '</div></section>\n<section class="alt"><div class="wrap"><h2>State directory</h2><div class="table-wrap"><table><thead><tr><th>State</th><th>Feed type</th><th>Venues</th><th>Metro pages</th></tr></thead><tbody>' + rows + "</tbody></table></div></div></section>\n" +
    '<section><div class="wrap">' + leadForm({ id: "states-sample" }) + "</div></section>\n<section class=\"alt\"><div class=\"wrap\"><h2>FAQ</h2>" + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/states/", title: "Liquor License Leads by State | " + BRAND, description: "Directory of pending liquor license application leads by state, plus newly issued licenses in issued-feed states.", body,
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"]]), datasetSchema(BRAND + " state directory", "State-by-state counts of pending liquor license applications and newly issued licenses.", "/states/", N.allTotal, "United States"), faqSchema(faqs), productSchema("/states/")], scripts: ["/states.js"] });
}

// Cadence honesty (Michael, 2026-12-24): delivery email is daily, but some
// feeds only gain new records weekly/monthly, and undated feeds effectively
// report the most recent month. Say so on those state/metro pages; never
// claim daily new leads where the feed isn't daily.
const CADENCE_NOTE = {
  FL: "New Florida venues arrive weekly, so new leads arrive about once a week in your weekly digest.",
  NJ: "New Jersey venues arrive monthly, so new leads arrive about once a month in your weekly digest.",
  CO: "New Colorado venues arrive monthly, so new leads arrive about once a month in your weekly digest.",
  MI: "Michigan venues arrive weekly and aren't dated, so monthly files cover the most recent two months (last + current) rather than day-by-day adds.",
  CA: "California filings aren't dated, so monthly files cover the most recent two months (last + current) rather than day-by-day adds \u2014 never an empty file.",
  VA: "Virginia filings aren't dated, so monthly files cover the most recent two months (last + current) rather than day-by-day adds \u2014 never an empty file.",
  PA: "Pennsylvania filings aren't dated, so monthly files cover the most recent two months (last + current) rather than day-by-day adds \u2014 never an empty file.",
  CT: "Connecticut filings aren't dated, so monthly files cover the most recent two months (last + current) rather than day-by-day adds \u2014 never an empty file.",
};
// Buyer-facing coverage limits; collection and filtering details stay internal.
const BUYER_NOTES = {
  TX: "Includes primary licenses and certificates such as Food and Beverage and Late Hours.",
  VA: "Includes tobacco, banquet, shipper, and carrier applications as well as retail venues.",
  IN: "Includes new applications and pending transfers.",
  WA: "Includes new applications and new owners taking over licensed businesses.",
  CO: "These are newly issued licenses, not pending applications.",
  MO: "These are newly issued licenses from a rolling window of about three weeks.",
  FL: "These are newly issued licenses from the last 90 days, not pending applications.",
  NC: "A temporary permit may already allow a venue to operate while its permanent permit is processed.",
  AZ: "Arizona coverage combines interim permits with licenses newly issued in the last 90 days; it is not a complete list of pending applications.",
  IL: "Illinois coverage is Chicago only.",
  MI: "Michigan coverage combines conditional licenses with newly appearing venue businesses.",
  TN: "These are newly issued licenses from the last 90 days. Beer-only venues are not included.",
  NJ: "These are newly issued licenses, changes of operator, and rebrands or relocations from the last 90 days.",
};
const pluralArea = (label) => ({ County: "counties", City: "cities", Town: "towns", Locality: "localities" }[label] || (String(label).toLowerCase() + "s"));
const cadenceNote = (st) => CADENCE_NOTE[st.code] || "";
const refreshedLine = (st) => cadenceNote(st)
  ? "We check for updates daily (about 8:15 a.m. Eastern). " + cadenceNote(st)
  : "Refreshed daily (about 8:15 a.m. Eastern)." + (/^refreshed daily\.?$/i.test(String(st.cadence || "").trim()) ? "" : " " + st.cadence + ".");

const publicFeedLabel = (st) => {
  const names = {
    TX: ["TABC", "Texas"], CA: ["California ABC", "California"],
    NY: ["New York State Liquor Authority", "New York"], VA: ["Virginia ABC", "Virginia"],
    PA: ["PLCB", "Pennsylvania"], IN: ["Indiana ATC", "Indiana"],
    OH: ["Ohio DOLC", "Ohio"], NC: ["North Carolina ABC", "North Carolina"],
    MI: ["MLCC", "Michigan"]
  };
  const pair = names[st.code];
  return pair ? st.feedLabel.replace(pair[0], pair[1]) : st.feedLabel;
};
const newLeadTitle = (place, issued) => {
  const topic = issued ? "Liquor Licenses" : "Liquor License Applications";
  return place.startsWith("New ") ? "New " + topic + " in " + place : "New " + place + " " + topic;
};
const pageHeading = (st) => newLeadTitle(st.name, isIssued(st)) + (st.code === "IL" ? " (Chicago)" : "");
const metroHeading = (st, m) => newLeadTitle(m.name, isIssued(st));

// ---------------- State hub ----------------
function stateFaqs(st, d) {
  const issued = isIssued(st);
  return [
    ["How current is the " + st.name + " feed?", refreshedLine(st) + " Every venue is labeled by status — pending, new, interim, or newly issued — so you always know what stage a venue is at."],
    [issued ? "Are these " + st.name + " licenses pending applications?" : "How many " + st.name + " liquor license applications are pending right now?",
      issued ? "No. The " + st.name + " feed lists " + publicFeedLabel(st) + ", not pending applications. The latest refresh lists " + fmt(d.count) + " " + nounFor(st) + ". We always label them newly issued."
        : "The latest refresh lists " + fmt(d.count) + " " + publicFeedLabel(st) + " (" + freshness(st, d) + "). Counts change daily as applications are filed and approved."],
    ["What do the " + st.name + " permit types mean?", "See the " + st.name + " permit-type decoder on this page. For example: " + st.decoder.slice(0, 3).map(([c, n]) => c + " = " + n).join("; ") + "."],
    ["What is included in the paid " + st.name + " lead file?", "Every venue for your coverage area with full business name, street address, city, " + st.areaLabel.toLowerCase() + ", permit type, status, and date where available, delivered by email as CSV (Single State weekly on Mondays; National daily only with new names), with one-click Google Search, Google Maps, and State LLC / Entity Lookup links on every row."],
    [issued ? "How often do new " + st.name + " liquor licenses come in?" : isMixed(st) ? "How often do new " + st.name + " liquor license leads come in?" : "How often do new " + st.name + " applications come in?", refreshedLine(st) + " Our list currently gives you " + fmt(d.count) + " " + nounFor(st) + (typeof d.newLast30 === "number" ? ", including " + fmt(d.newLast30) + " first added in the last 30 days" : "") + ", with " + st.areaLabel.toLowerCase() + " totals and plain-English permit types. " + (issued ? "These are newly issued licenses, not pending applications. " : isMixed(st) ? "Each venue is labeled by status so you can choose which ones to contact. " : "") + "The free sample masks business names; paid files include full business names and street addresses and arrive by email as CSV (Single State weekly on Mondays; National daily only with new names)."],
    ["Can I get a free " + st.name + " sample list?", "Yes. Use the Get Free Sample List form on this page to receive a clean, deduplicated sample list of upcoming " + st.name + " openings by email, with plain-English license types included."],
  ];
}

function howToFindSection(st, d) {
  const issued = isIssued(st);
  const mixed = isMixed(st);
  const heading = issued
    ? "Start reaching out to newly licensed " + st.name + " venues"
    : mixed
      ? "Start reaching out to new " + st.name + " venues"
      : "Start reaching out to new " + st.name + " venues";
  const kind = issued ? "newly issued licenses" : mixed ? "pending-subset and newly issued records" : "pending applications";
  const steps = [
    "Liquor Permit Leads provides " + st.name + " " + kind + ", cleaned, deduplicated, and labeled by status, so your team can start outreach.",
    "Use the " + st.areaLabel.toLowerCase() + " counts and the permit-type decoder on this page to see where new venues are concentrated and what each permit type usually means.",
    "Download the free redacted sample, or request the free sample list, to see the columns before subscribing. Street addresses and full business names are withheld in public samples.",
    "Paid files arrive by email: Single State weekly on Mondays, National daily only when there are new names.",
  ];
  return '<section><div class="wrap prose"><h2>' + esc(heading) + '</h2><p>The latest refresh lists <strong>' + fmt(d.count) + '</strong> ' + esc(nounFor(st)) + ' in ' + esc(st.name) + '.</p><ol>' + steps.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ol><p>Guides: <a href="/how-to-find-new-restaurants-before-they-open/">How to find new restaurants before they open</a> · <a href="/for-pos-sales/">POS and merchant services</a> · <a href="/for-commercial-insurance/">commercial insurance</a> · <a href="/for-liquor-distributors/">liquor distributors</a> · <a href="/for-construction-trades/">construction trades</a> · <a href="/free-sample/">free sample</a>.</p></div></section>\n\n';
}

function statePage(st) {
  const d = stateData(st);
  const issued = isIssued(st);
  const faqs = stateFaqs(st, d);
  const title = pageHeading(st) + " | " + BRAND;
  const desc = issued
    ? "Newly issued " + st.name + " liquor licenses: reach new bars and restaurants as they prepare to open. " + fmt(d.count) + " " + nounFor(st) + ", with " + st.areaLabel.toLowerCase() + " counts, permit types, and a free sample."
    : (st.name.startsWith("New ") ? "New liquor license applications in " + st.name : "New " + (st.code === "IL" ? "Chicago, Illinois" : st.name) + " liquor license applications") + ": reach bars and restaurants opening soon. " + fmt(d.count) + " " + nounFor(st) + ", with " + st.areaLabel.toLowerCase() + " counts, permit types, and a free sample list.";
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(freshness(st, d)) + " " + kindBadge(st) + "</div>\n" +
    "<h1>" + esc(pageHeading(st)) + "</h1>\n" +
    '<p class="lead">' + (issued ? "Recently approved " : isMixed(st) ? "Pending-subset and newly issued " : "Pending ") + esc(st.name) + " liquor licenses, cleaned and delivered weekly by email (Mondays) for hospitality vendors. <strong>" + fmt(d.count) + "</strong> " + esc(nounFor(st)) + " in the latest refresh." + (issued ? " <strong>These are newly issued licenses, not pending applications.</strong>" : isMixed(st) ? " <strong>Mixed feed: pending subset plus newly issued licenses, each labeled by status.</strong>" : "") + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="#state-sample">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">Subscribe: ' + esc(st.name) + " $" + pricingForState(st.code).annual + "/mo billed annually</a></div>\n" + termsNote() +
    '<div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(nounFor(st)) + '</span></div><div class="kpi"><b>' + fmt(d.areaCount) + "</b><span>" + esc(pluralArea(st.areaLabel)) + ' represented</span></div><div class="kpi"><b>' + (d.permitTypes || []).length + (d.permitTypes && d.permitTypes.length >= 15 ? "+" : "") + '</b><span>permit types in feed</span></div><div class="kpi"><b>' + st.metros.length + "</b><span>" + (st.metros.length === 1 ? "metro page" : "metro pages") + "</span></div></div>\n" +
    (d.refreshStatus === "stale" ? '<div class="callout">The ' + esc(st.name) + " feed could not be refreshed today; showing the last-known-good counts.</div>" : "") +
    (st.code === "WA" && d.sourceMeta && d.sourceMeta.errorBanner ? '<div class="callout">This feed currently carries a known data-quality notice; counts may be off until it clears.</div>' : "") +
    "</div></section>\n\n" +
    '<section><div class="wrap grid-2"><div><h2>Top ' + esc(pluralArea(st.areaLabel)) + " by " + esc(nounFor(st)) + "</h2>" + areaTable(st, d) + '</div><div><h2>Permit-type breakdown</h2>' + typeBars(d.permitTypes, 8) + "</div></div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.name) + ' metro pages</h2>' + metroCards(st) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>' + esc(st.name) + " permit-type decoder</h2>" + decoderTable(st) + "</div></section>\n\n" +
    samplePreviewSection("Sample " + st.name + " file (enriched format)", previewEntries(st, statePreviewRows(st)), st.code, st.code) +
    '<section><div class="wrap"><h2>About this ' + esc(st.name) + ' list</h2><div class="prose"><p>' + esc(BUYER_NOTES[st.code] || "") + '</p><p>Venues are normalized into one format, deduplicated, and labeled by status.' + (cadenceNote(st) ? " " + esc(cadenceNote(st)) : " " + esc(st.cadence) + ".") + '</p></div></div></section>\n\n' +
    '<section class="alt"><div class="wrap">' + leadForm({ st, id: "state-sample" }) + "</div></section>\n\n" +
    howToFindSection(st, d) + '<section><div class="wrap"><h2>' + esc(st.name) + " FAQ</h2>" + faqHtml(faqs) + '</div></section>\n' +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.name) + " pricing</h2>" + pricingCards(st.code) + '<p class="muted">Explore other states: ' + STATES.filter((x) => x.code !== st.code).map((x) => '<a href="' + statePath(x) + '">' + esc(x.name) + "</a>").join(" · ") + ' · <a href="/free-sample/">Get Free Sample List</a></p></div></section>';
  return layout({ path: statePath(st), title, description: desc, body, nav: "/states/",
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)]]), datasetSchema(pageHeading(st), st.name + " " + nounFor(st) + ", cleaned and refreshed daily.", statePath(st), d.count, st.name, st), faqSchema(faqs), productSchema(statePath(st))] });
}

// ---------------- Opening-soon metro template ----------------
// Enabled per state in site/config.json "openingSoonMetros" (e.g. {"TX": ["*"]}).
// Data comes from metro.opening in site/data/states-summary.json, which the
// daily sync regenerates from that day's venue rows (masked names only).
const OPENING_SOON = cfg.openingSoonMetros || {};
const openingSoonEnabled = (st, m) => {
  const v = OPENING_SOON[st.code];
  return Array.isArray(v) && (v.includes("*") || v.includes(m.slug));
};
const OPENING_USERS = [
  ["POS and payments", "New venues pick a POS and payment processor before opening day. Reaching them while the application is in progress gets you in before contracts are signed."],
  ["Kitchen and hood equipment", "Restaurants in the pipeline are planning build-outs, hood installs, and equipment purchases."],
  ["Linen and uniform services", "New bars and restaurants need linen, towel, mat, and uniform service lined up before they open."],
  ["Beer and wine reps", "New on-premise accounts set up distribution early. Be the first rep to call."],
  ["Commercial insurance", "Liquor liability, property, and workers' comp are usually bound before opening."],
  ["Signage", "New bars, restaurants, and stores need exterior signs, menus, and branding before launch."],
  ["Construction and build-out", "Contractors and trades can bid tenant improvements while the venue is still getting licensed."],
];
const money = (n) => "$" + Number(n).toFixed(2).replace(/\.00$/, "");

const OPENING_PLACES = {
  "bay-area": { place: "the Bay Area", adj: "Bay Area" },
  "triad": { place: "the North Carolina Triad", adj: "North Carolina Triad" },
  "jersey-shore": { place: "the Jersey Shore", adj: "Jersey Shore" },
  "tacoma-spokane": { place: "Tacoma and Spokane", adj: "Tacoma and Spokane" },
};
const openingPlace = (m) => OPENING_PLACES[m.slug]?.place || m.name;
const openingHeading = (m) => "New Restaurants and Bars Opening in " + openingPlace(m);

const OPENING_MIXED = {
  AZ: { noun: "interim permits and newly issued liquor licenses", state: "interim permits and newly issued licenses" },
  IL: { noun: "pending liquor license applications and newly issued liquor licenses", state: "Chicago pending applications and newly issued licenses" },
  MI: { noun: "conditional licenses and newly appearing venue licenses", state: "conditional licenses and newly appearing venue licenses" },
};
const openingNoun = (st) => st.code === "NJ" ? "newly issued liquor licenses and license changes"
  : isIssued(st) ? "newly issued liquor licenses"
  : OPENING_MIXED[st.code] ? OPENING_MIXED[st.code].noun
  : isMixed(st) ? "new and newly issued liquor licenses"
  : "new liquor license applications";

const arrivalCadence = (st) => ({ FL: "weekly", NJ: "monthly", CO: "monthly", MI: "weekly" })[st.code] || "";

const openingType = (type) => ({
  "Seasonal Retail Consumption (34)": "Seasonal bar or restaurant",
  "Seasonal Retail Consumption (35)": "Seasonal retail store",
  "Beer and Light Wine by the Drink": "Bar or restaurant serving beer and wine",
})[type] || type;

// Fail closed if a future data refresh ever contains a name that isn't masked.
const openingSafeName = (name) => {
  const s = String(name || "").trim();
  if (!s) return "Not listed";
  if (s === "Not listed" || s === "Name withheld") return s;
  const safe = s.split(/\s+/).every((w) => {
    const parts = w.split("•");
    const visible = parts[0].match(/[\p{L}\p{N}]/gu) || [];
    if (parts.length > 1) return visible.length <= 2 && parts[parts.length - 1] === "" && parts.slice(1, -1).every((x) => x === "");
    return !/[\p{L}\p{N}]/u.test(w);
  });
  return safe ? s : "Name withheld";
};

function openingSoonMetroPage(st, m) {
  const d = metroData(st, m);
  const sd = stateData(st);
  const o = d.opening || null;
  const issued = isIssued(st);
  const mixed = isMixed(st);
  const price = pricingForState(st.code);
  const sampleHref = "/free-sample/?state=" + st.code;
  const updated = fmtDate(DATA.generatedAt);
  const place = openingPlace(m);
  const adj = OPENING_PLACES[m.slug]?.adj || m.name;
  const loc = st.code === "IL" ? "Chicago, Illinois"
    : m.slug === "triad" ? "the North Carolina Triad (Guilford & Forsyth Counties)"
    : m.slug === "bay-area" || m.slug === "jersey-shore" || m.slug === "detroit" ? "the " + m.label
    : m.label;
  const h1 = openingHeading(m);
  const title = h1 + " | " + BRAND;
  const noun = openingNoun(st);
  const cadence = arrivalCadence(st);
  const sub = issued || mixed
    ? (cadence ? "Checked daily, with new venues added " + cadence + ". This list covers " : "Updated daily with ") + noun + " for restaurants, bars, and stores in " + loc + "."
    : "Updated daily from new liquor license applications for restaurants, bars, and stores in " + loc + ".";
  const coverage = issued
    ? (BUYER_NOTES[st.code] || "These are newly issued licenses.").replace(/, not pending applications/, "")
    : (mixed || ["WA", "IN", "NC"].includes(st.code) ? (BUYER_NOTES[st.code] || "") + (st.code === "IL" ? " Each venue in the full list is labeled by status, so pending applications and newly issued licenses are easy to tell apart." : mixed ? " Each venue is labeled by status in the full list." : "") : "");
  const refreshPhrase = cadence ? "checked daily" : "updated daily";
  const desc = fmt(d.count) + " " + noun + " in " + loc + " right now" + (o && o.newLast30 >= 3 ? ", " + fmt(o.newLast30) + " new in the last 30 days" : "") + ". See the restaurants, bars, and stores opening soon in " + place + ", " + refreshPhrase + ". Free sample list, no login.";
  const others = st.metros.filter((x) => x.slug !== m.slug);
  const thin = o ? o.newLast30 < 3 : false;
  const stateNoun = OPENING_MIXED[st.code]?.state || nounFor(st);
  const statewide = st.code === "IL" ? "Illinois (Chicago only)" : st.name + " statewide";
  const dateLabel = st.code === "NJ" ? "Month" : issued ? "Issue date" : mixed ? "Date" : "Application date";
  const formatEntryDate = (v) => st.code === "NJ" && /^\d{4}-\d{2}/.test(v)
    ? new Date(v.slice(0, 7) + "-15T12:00:00Z").toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone: "America/New_York" })
    : fmtDate(v);

  // Data block
  let dataBlock;
  if (o) {
    const kpis = '<div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(noun) + " in " + esc(loc) + '</span></div>' +
      '<div class="kpi"><b>' + fmt(o.newLast7) + '</b><span>new in the last 7 days</span></div>' +
      '<div class="kpi"><b>' + fmt(o.newLast30) + '</b><span>new in the last 30 days</span></div>' +
      '<div class="kpi"><b>' + fmt(sd.count) + "</b><span>" + esc(statewide) + "</span></div></div>";
    const types = (o.businessTypes || []).slice(0, 10);
    const typeMax = Math.max(1, ...types.map((t) => t.count));
    const typeHtml = types.length
      ? '<div class="bars">' + types.map((t) => '<div class="bar"><span>' + esc(openingType(t.type)) + '</span><div class="track"><div class="fill" style="width:' + Math.round((t.count / typeMax) * 100) + '%"></div></div><b>' + fmt(t.count) + "</b></div>").join("\n") + "</div>"
      : '<p class="muted">No business-type breakdown in the latest refresh.</p>';
    const cities = o.topCities || [];
    const cityHtml = cities.length
      ? '<div class="table-wrap"><table><thead><tr><th>City</th><th>Venues</th></tr></thead><tbody>' + cities.map((c) => "<tr><td>" + esc(c.name) + "</td><td>" + fmt(c.count) + "</td></tr>").join("") + "</tbody></table></div>"
      : '<p class="muted">City breakdown not available in the latest refresh.</p>';
    const recent = o.recent || [];
    let thinNote = "";
    if (thin) {
      const n = o.newLast30;
      const unit = issued ? (n === 1 ? "newly issued license" : "newly issued licenses")
        : mixed ? (n === 1 ? "new venue" : "new venues")
        : (n === 1 ? "new application" : "new applications");
      let note = "";
      if (d.count > 0 && recent.length) {
        note = d.count === 1
          ? "The venue below is on the current list for " + place + " and ready for outreach."
          : "The current list for " + place + " has " + fmt(d.count) + " venues you can target; the entries below are masked examples.";
      } else {
        note = "Request a free sample to see venues from the rest of " + st.name + ".";
      }
      note += n === 0
        ? " We haven't recorded any " + unit + " here in the last 30 days."
        : " We recorded " + fmt(n) + " " + unit + " here in the last 30 days.";
      if (cadence) note += " We receive new venues for " + st.name + " " + (cadence === "monthly" ? "once a month." : "once a week.");
      const rest = Math.max(0, sd.count - d.count);
      if (st.code !== "IL" && rest > 0) {
        note = esc(note) + ' For a wider territory, the <a href="' + statePath(st) + '">' + esc(st.name) + " list</a> includes " + fmt(rest) + (rest === 1 ? " more venue" : " more venues") + " across the rest of the state.";
      } else {
        note = esc(note);
      }
      thinNote = '<div class="callout">' + note + "</div>";
    }
    const showDate = !recent.length || recent.some((r) => r.date);
    const showZip = !recent.length || recent.some((r) => r.postal);
    const cols = 3 + (showDate ? 1 : 0);
    const recentHtml = '<div class="table-wrap"><table class="stacked-mobile" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Business (masked)</th><th role="columnheader">Business type</th><th role="columnheader">' + (showZip ? "City / ZIP" : "City") + "</th>" + (showDate ? '<th role="columnheader">' + dateLabel + "</th>" : "") + "</tr></thead><tbody role=\"rowgroup\">" +
      (recent.length ? recent.map((r) => '<tr role="row"><td role="cell" data-label="Business (masked)">' + esc(openingSafeName(r.name)) + '</td><td role="cell" data-label="Business type">' + esc(openingType(r.type)) + '</td><td role="cell" data-label="' + (showZip ? "City / ZIP" : "City") + '">' + esc([r.city, r.postal].filter(Boolean).join(" ") || "–") + "</td>" + (showDate ? '<td role="cell" data-label="' + esc(dateLabel) + '" class="nw">' + esc(r.date ? formatEntryDate(r.date) : "–") + "</td>" : "") + "</tr>").join("\n")
        : '<tr><td colspan="' + cols + '" class="muted">No recent entries in the latest refresh.</td></tr>') +
      "</tbody></table></div>" +
      '<p class="muted small">Business names are masked on this page and in the free sample. Subscribers get every row with the full business name, street address, ZIP, and available contact details.</p>';
    const recentHeading = recent.length === 1 ? "Latest " + esc(adj) + " entry" : recent.length ? fmt(recent.length) + (showDate ? " most recent " : " ") + esc(adj) + " entries" : "Recent " + esc(adj) + " entries";
    dataBlock = '<section id="opening-soon-data"><div class="wrap"><h2>' + esc(adj) + " opening soon: latest numbers</h2>" +
      '<p class="muted">Last updated ' + esc(updated) + ". " + (cadence ? "Checked every morning." : "Refreshed every morning.") + "</p>" + kpis + thinNote + "</div></section>\n\n" +
      '<section class="alt"><div class="wrap grid-2"><div><h2>Business types in ' + esc(place) + "</h2>" + typeHtml + '</div><div><h2>Top cities in ' + esc(loc) + "</h2>" + cityHtml + "</div></div></section>\n\n" +
      '<section><div class="wrap"><h2>' + recentHeading + "</h2>" + recentHtml + "</div></section>\n\n";
  } else {
    dataBlock = '<section id="opening-soon-data"><div class="wrap"><h2>' + esc(adj) + ' opening soon: latest numbers</h2><p class="muted">Last updated ' + esc(updated) + '.</p><div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(noun) + " in " + esc(loc) + '</span></div><div class="kpi"><b>' + fmt(sd.count) + "</b><span>" + esc(statewide) + "</span></div></div></div></section>\n\n" +
      '<section class="alt"><div class="wrap"><h2>Recent ' + esc(adj) + ' entries</h2><div class="table-wrap"><table class="stacked-mobile" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Business (masked)</th><th role="columnheader">City</th><th role="columnheader">' + dateLabel + '</th></tr></thead><tbody role="rowgroup">' +
      ((d.samples || []).length ? d.samples.map((r) => '<tr role="row"><td role="cell" data-label="Business (masked)">' + esc(openingSafeName(r.name)) + '</td><td role="cell" data-label="City">' + esc(cleanLabel(r.city)) + '</td><td role="cell" data-label="' + esc(dateLabel) + '" class="nw">' + esc(r.date ? formatEntryDate(r.date) : "–") + "</td></tr>").join("\n") : '<tr><td colspan="3" class="muted">No recent entries in the latest refresh.</td></tr>') +
      '</tbody></table></div><p class="muted small">Business names are masked on this page and in the free sample. Subscribers get every row with the full business name, street address, ZIP, and available contact details.</p></div></section>\n\n';
  }

  const userList = issued ? OPENING_USERS.map(([v, t]) => {
    if (v === "POS and payments") return [v, "Newly licensed venues set up a POS and payment processor as they prepare to open. Reaching them now gets you in before contracts are signed."];
    if (v === "Kitchen and hood equipment") return [v, "Newly licensed restaurants and venues are finishing build-outs and buying hoods and equipment."];
    if (v === "Construction and build-out") return [v, "Contractors and trades can bid finishing work, repairs, and tenant improvements for newly licensed venues."];
    return [v, t];
  }) : OPENING_USERS;
  const users = '<section class="alt"><div class="wrap"><h2>Who uses the ' + esc(adj) + ' list</h2><ul class="roi">' +
    userList.map(([v, t]) => "<li><strong>" + v + ":</strong> " + t + "</li>").join("") +
    '</ul><p><a href="' + sampleHref + '">Get a free ' + esc(st.name) + ' sample list</a> to see the format for your line of business.</p></div></section>\n\n';

  const priceLine = price ? esc(st.name) + " plan: " + money(price.monthly) + "/mo, or " + money(price.annual) + "/mo billed annually." : "";
  const cta = '<section><div class="wrap"><h2>Get the full ' + esc(adj) + ' list</h2><p>The free sample shows masked names so you can judge the fit. Subscribers get every new ' + esc(adj) + ' venue with full business names, addresses, and available contact details. Paid files arrive by email as CSV: Single State weekly on Mondays, National daily only when there are new names. ' + priceLine + '</p>' +
    '<div class="cta-row"><a class="btn btn-primary" href="' + sampleHref + '">Get Free Sample List</a><a class="btn btn-outline" href="#metro-sample">Email me the ' + esc(adj) + ' sample</a>' +
    (price ? '<a class="btn btn-outline" href="' + checkout("state", st.code) + '"' + checkoutAttrs(checkout("state", st.code)) + ">Subscribe: " + esc(st.name) + " " + money(price.annual) + "/mo billed annually</a>" : "") + "</div>" + (price ? termsNote() : "") + "</div></section>\n\n";

  const frequency = cadenceNote(st) ? refreshedLine(st)
    : "Refreshed daily (about 8:15 a.m. Eastern)." + ({
        MO: " This list covers a rolling window of about three weeks.",
        WA: " This list covers the past 30 days.",
        NC: " Temporary permits may be issued the same day.",
        IL: " Pending applications roll over six weeks."
      }[st.code] || "");
  const faqs = [
    ["How many new restaurants and bars are opening in " + place + "?", "The latest refresh lists " + fmt(d.count) + " " + noun + " in " + loc + (o ? (o.newLast30 === 0 ? "" : ", including " + fmt(o.newLast7) + " added in the last 7 days and " + fmt(o.newLast30) + " in the last 30 days") : "") + ". " + (st.code === "IL" ? "Illinois coverage is Chicago only." : "Statewide, " + st.name + " has " + fmt(sd.count) + " " + stateNoun + ".")],
    ...(coverage && (issued || mixed) ? [["What is included in the " + adj + " list?", coverage + (mixed ? "" : " Every venue in the full list is labeled by status.")]] : []),
    ["How often is the " + adj + " list updated?", (st.code === "TX" ? "Every day, around 8:15 a.m. Eastern." : frequency) + " This page was last updated " + updated + "."],
    ["What kinds of businesses are on the " + adj + " list?", o && (o.businessTypes || []).length ? "In the latest refresh: " + o.businessTypes.slice(0, 5).map((t) => openingType(t.type).toLowerCase() + " (" + fmt(t.count) + ")").join(", ") + "." : issued ? "Restaurants, bars, liquor stores, beer and wine stores, and other venues with newly issued liquor licenses." : mixed ? "Restaurants, bars, liquor stores, beer and wine stores, and other venues." : "Restaurants, bars, liquor stores, beer and wine stores, and other venues applying for a liquor license."],
    ["Why are business names masked?", "Names are masked on this page and in the free sample. Subscribers receive full business names, street addresses, ZIP codes, and available contact details."],
    ["Can I get a free " + adj + " sample?", 'Yes. <a href="' + sampleHref + '">Get the free sample list</a> with no login and no credit card, or use the sample form on this page.'],
    ["How much does the " + st.name + " list cost?", price ? "The " + st.name + " plan is " + money(price.monthly) + " per month, or " + money(price.annual) + " per month billed annually. " + (st.code === "IL" ? "It covers Chicago, Illinois." : "It covers every " + st.name + " metro, including " + place + ".") : "See the pricing page for current plans."],
  ];

  const links = '<p class="muted">More in ' + esc(st.name) + ': <a href="' + statePath(st) + '">' + esc(st.code === "IL" ? "Illinois coverage" : st.name + " statewide") + "</a>" +
    (others.length ? " · " + others.map((x) => '<a href="' + metroPath(st, x) + '">' + esc(openingSoonEnabled(st, x) ? "New restaurants and bars opening in " + openingPlace(x) : x.name) + "</a>").join(" · ") : "") +
    ' · <a href="' + sampleHref + '">Get Free Sample List</a> · <a href="/pricing/">Pricing</a></p>';

  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(loc) + " · Last updated " + esc(updated) + " " + kindBadge(st) + "</div>\n" +
    "<h1>" + esc(h1) + "</h1>\n" +
    '<p class="lead">' + esc(sub) + " <strong>" + fmt(d.count) + "</strong> " + esc(noun) + " in " + esc(loc) + " right now. Reach new " + esc(adj) + " venues while they are still choosing vendors." + (coverage ? " <strong>" + esc(coverage) + "</strong>" : "") + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="' + sampleHref + '">Get Free Sample List</a><a class="btn btn-outline" href="#metro-sample">Email me the ' + esc(adj) + " sample</a></div>\n" +
    "</div></section>\n\n" +
    dataBlock + users +
    '<section><div class="wrap">' + leadForm({ st, m, id: "metro-sample", heading: "Free " + adj + " sample list", sub: "No login, no credit card. We'll email a clean, deduplicated sample of " + (issued ? "newly licensed " + adj + " venues" : "upcoming " + adj + " openings") + ", with plain-English license types included." }) + "</div></section>\n\n" +
    cta +
    '<section class="alt"><div class="wrap"><h2>' + esc(adj) + " FAQ</h2>" + faqHtml(faqs) + links + "</div></section>";

  const ds = datasetSchema(h1, fmt(d.count) + " " + noun + " in " + loc + ", " + refreshPhrase + ".", metroPath(st, m), d.count, st.code === "IL" ? loc : m.label + ", " + st.name, st);
  ds.dateModified = DATA.generatedAt;
  ds.keywords = ["new restaurants opening in " + place, "new bars opening in " + place, "restaurant leads " + place, adj + " new business leads", ...ds.keywords];
  const schemas = [breadcrumb([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]), ds, faqSchema(faqs), productSchema(metroPath(st, m))];
  if (o && (o.recent || []).length) {
    schemas.push({ "@context": "https://schema.org", "@type": "ItemList", name: "Most recent " + adj + " entries (business names masked)", numberOfItems: o.recent.length,
      itemListElement: o.recent.map((r, i) => ({ "@type": "ListItem", position: i + 1, name: openingSafeName(r.name) + " (" + openingType(r.type) + ", " + [r.city, r.postal].filter(Boolean).join(" ") + ")" })) });
  }
  if (issued) {
    for (const schema of schemas) {
      if (schema["@type"] === "Product") {
        schema.name = BRAND + " – Newly Issued Liquor License Leads";
        schema.description = schema.description.replace("pending liquor license applications (and newly issued licenses in issued-feed states)", "newly issued liquor licenses (and new license applications in other covered states)");
      }
    }
  }
  const page = layout({ path: metroPath(st, m), title, description: desc, body, nav: "/states/", schemas });
  if (!issued) return page;
  return page
    .replace("Daily-refreshed lists of pending liquor license and permit applications", "Newly issued liquor license leads")
    .replace("Listings may contain errors or change as applications are reviewed. Some states include newly issued licenses rather than pending applications, and some combine a pending subset with newly issued licenses; every row is labeled by status and newly issued rows are never described as pending.", "Listings may contain errors or change over time. " + esc(st.name) + " listings are newly issued licenses; other states may list new license applications or a mix of license types. Every row is labeled by status.");
}

// ---------------- Metro ----------------
const VENDOR_ROI = [
  ["POS &amp; payments", "New venues choose a POS before opening day. Reaching applicants during licensing gets you in before contracts are signed."],
  ["Commercial insurance", "Liquor liability, property, and workers' comp are usually bound before opening; pending applications flag venues that need quotes."],
  ["Hood &amp; kitchen equipment", "Restaurant applicants are planning build-outs, hood installs, and equipment purchases."],
  ["Beverage distributors", "New on-premise accounts set up distribution early; be the first rep to call."],
  ["Signage &amp; build-out", "New bars and restaurants need exterior signage, menus, and branding before launch."],
];

function metroPage(st, m) {
  if (openingSoonEnabled(st, m)) return openingSoonMetroPage(st, m);
  const d = metroData(st, m);
  const sd = stateData(st);
  const issued = isIssued(st);
  const word = issued ? "newly issued liquor licenses" : isMixed(st) ? "pending-subset and newly issued liquor licenses" : st.code === "WA" ? "new liquor license applications" : "pending liquor license applications";
  const faqs = [
    ["How many " + word + " are there in " + m.label + "?", "The latest refresh lists " + fmt(d.count) + " " + word + " in " + m.label + ", out of " + fmt(sd.count) + " " + nounFor(st) + " statewide in " + st.name + "."],
    ["How current is the " + m.name + " feed?", refreshedLine(st) + " Every venue is labeled by status, so pending and newly issued venues are never mixed up."],
    ["What does a " + m.name + " lead include?", "Subscribers get business name, street address, city, " + st.areaLabel.toLowerCase() + ", permit type, status, and date where available, delivered weekly by email (Mondays; National daily only with new names)."],
    ["Can I get a free " + m.name + " sample list?", "Yes. Use the Sample Local List form on this page to receive a clean, deduplicated sample list of upcoming " + m.name + " openings by email, with plain-English license types included."],
  ];
  const others = st.metros.filter((x) => x.slug !== m.slug);
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(freshness(st, d.count ? d : sd)) + " " + kindBadge(st) + "</div>\n" +
    "<h1>" + esc(metroHeading(st, m)) + "</h1>\n" +
    '<p class="lead"><strong>' + fmt(d.count) + "</strong> " + esc(word) + " in " + esc(m.label) + ". Reach new " + esc(m.name) + " venues while they are still choosing vendors." + (issued ? " <strong>Newly issued licenses, not pending applications.</strong>" : "") + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="#metro-sample">Sample Local List: ' + esc(m.name) + '</a><a class="btn btn-outline" href="' + checkout("state", st.code) + '"' + checkoutAttrs(checkout("state", st.code)) + ">Get all " + esc(st.name) + " leads: $" + pricingForState(st.code).annual + "/mo billed annually</a></div>\n" + termsNote() +
    '<div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(m.label) + '</span></div><div class="kpi"><b>' + fmt(sd.count) + "</b><span>" + esc(st.name) + " statewide</span></div><div class=\"kpi\"><b>" + (sd.count ? Math.round((d.count / sd.count) * 100) : 0) + '%</b><span>share of state</span></div><div class="kpi"><b>' + (d.permitTypes || []).length + "</b><span>permit types locally</span></div></div></div></section>\n\n" +
    '<section><div class="wrap grid-2"><div><h2>' + esc(m.name) + ' permit-type breakdown</h2>' + typeBars(d.permitTypes, 8) + '</div><div><h2>Why local vendors use ' + esc(m.name) + ' leads</h2><ul class="roi">' + VENDOR_ROI.map(([v, t]) => "<li><strong>" + v + ":</strong> " + t + "</li>").join("") + "</ul></div></div></section>\n\n" +
    samplePreviewSection("Sample " + m.label + " file (enriched format)", previewEntries(st, d.samples || []), st.code, st.code) +
    '<section><div class="wrap">' + leadForm({ st, m, id: "metro-sample" }) + "</div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.name) + " permit-type decoder</h2>" + decoderTable(st) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>' + esc(m.name) + " FAQ</h2>" + faqHtml(faqs) + '<p class="muted">More in ' + esc(st.name) + ': <a href="' + statePath(st) + '">' + esc(st.name) + " " + esc(nounFor(st)) + "</a>" + (others.length ? " · " + others.map((x) => '<a href="' + metroPath(st, x) + '">' + esc(x.name) + "</a>").join(" · ") : "") + ' · <a href="/free-sample/">Get Free Sample List</a> · <a href="/pricing/">Pricing</a></p></div></section>';
  return layout({ path: metroPath(st, m), title: metroHeading(st, m) + (ALL_METROS.filter((x) => x.m.name === m.name).length > 1 ? " (" + st.code + ")" : "") + " | " + BRAND,
    description: (issued ? "Newly issued liquor licenses in " : "New liquor license applications in ") + m.label + ", " + st.code + ": reach bars and restaurants opening soon. " + fmt(d.count) + " " + word + ", with local permit types, redacted samples, and a free Sample Local List.",
    body, nav: "/states/",
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]), datasetSchema(m.name + " " + word, word + " in " + m.label + ", cleaned and refreshed daily.", metroPath(st, m), d.count, m.label + ", " + st.name, st), faqSchema(faqs), productSchema(metroPath(st, m))] });
}

// ---------------- Free sample hub ----------------
function freeSamplePage() {
  const faqs = [
    ["What is in the free sample list?", "A clean, deduplicated sample list of upcoming openings for your chosen state or metro, with plain-English license types included."],
    ["Does the free sample list include street addresses?", "No. Free sample lists are redacted previews. Paid files include full business names, street addresses, ZIPs, and available contact details."],
    BUDGET_FAQ,
    ["Is it really free?", "Yes, and no credit card is required."],
  ];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Get Free Sample List", "/free-sample/"]]) + '<h1>Get Free Sample List</h1><p class="lead">Pick your state, metro, and vendor category to get a clean, deduplicated Sample Local List of upcoming local openings, with plain-English license types included. <span id="plan-note" class="muted"></span></p></div></section>\n' +
    '<section><div class="wrap">' + leadForm({ id: "sample-hub", heading: "Sample Local List", sub: "Choose your state, metro, and vendor category. We email your sample list right away." }) + "</div></section>\n" +
    samplePreviewSection("Preview: the enriched sample file", nationalPreviewEntries(), "ALL", "all-states") +
    '<section><div class="wrap"><h2>Download a free sample CSV</h2><p>Redacted samples in the exact subscriber format: masked business names, street addresses withheld, plain-English permit types, and the same one-click lookup columns (<code>google_search_url</code>, <code>google_maps_url</code>, <code>entity_lookup_url</code>). Both versions include the Est. Project Budget band, Budget Basis, and Budget Confidence columns. The enriched version adds Best Contact, role, phone, email, confidence, and evidence (sample contacts are illustrative examples; real files carry researched contacts).</p>' +
    '<div class="dl-groups"><div class="dl-group"><h3>Standard sample</h3><p class="dl-chips"><a class="chip chip-primary" href="/api/sample-csv?state=ALL" rel="nofollow" download>All states</a>' + STATES.map((x) => '<a class="chip" href="/api/sample-csv?state=' + x.code + '" rel="nofollow" download>' + esc(x.code) + "</a>").join("") + '</p></div>' +
    '<div class="dl-group enrich-group"><h3>Enriched sample <span class="muted">(with decision-maker contacts)</span></h3><p class="dl-chips"><a class="chip chip-primary" href="/api/sample-csv?state=ALL&enriched=1" rel="nofollow" download>All states</a>' + STATES.map((x) => '<a class="chip" href="/api/sample-csv?state=' + x.code + '&enriched=1" rel="nofollow" download>' + esc(x.code) + "</a>").join("") + "</p></div></div></div></section>\n" + '<section class="alt"><div class="wrap"><h2>Sample Local List by state</h2>' + stateCards(false) + '</div></section>\n<section><div class="wrap"><h2>FAQ</h2>' + faqHtml(faqs) + "</div></section>\n" + csvColumnsSection();
  return layout({ path: "/free-sample/", title: "Get Free Sample List – Liquor License Leads by State & Metro | " + BRAND, description: "Get a free sample list of upcoming local openings from pending liquor license applications for any covered state or metro: clean, deduplicated, with plain-English license types.", body,
    schemas: [breadcrumb([["Home", "/"], ["Get Free Sample List", "/free-sample/"]]), faqSchema(faqs), productSchema("/free-sample/"), datasetSchema(BRAND + " free samples", "Free redacted samples of pending liquor license applications by state and metro.", "/free-sample/", N.allTotal, "United States")] });
}

// ---------------- Pricing ----------------
const TRUST_FAQS = [
  ["What is the difference between pending applications and newly issued licenses?", PENDING_STATE_COUNT + " states carry pending, new, or interim-permit applications, which help you reach venues before they open. Newly-issued states (" + ISSUED_STATE_NAMES + ") are always labeled newly issued. Mixed states combine a pending subset with newly issued licenses, and every venue is labeled by status."],
  ["Are duplicate venues removed from the lead list?", "Yes. We deduplicate venues to one row per location. Secondary or subordinate permits at the same address are merged into the primary permit, while clearly different operations or suites at the same address stay separate."],
  ["Are full lead lists shown on the site?", "No. Site pages show only aggregate counts, top areas, permit-type breakdowns, and up to 5 masked sample rows per state and metro. Free sample CSVs mask business names and withhold street addresses. Full lists with business names and street addresses are delivered only to paying subscribers by email."],
];
function pricingPage() {
  const faqs = [
    LAUNCH_FAQ,
    ["How many new leads will I get each month, and what does that work out to per lead?", "National adds " + approxCount(NAT_NEW30) + " new leads a month* (" + NEW30_PCT + "% of the " + fmt(TOTAL_RECORDS) + " venues tracked; the other " + fmt(LIBRARY_RECORDS) + ", " + LIBRARY_PCT + "%, is the full library (last year)). That works out to " + NAT_PER_LEAD + " per new lead on annual billing ($" + PRICE_NATIONAL.toFixed(2) + "/mo billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr, last year + next year included) or " + NAT_PER_LEAD_MONTHLY + " monthly ($" + PRICE_NATIONAL_MONTHLY + "/mo, last month + current month). Single State depends on the state (for example " + stateEconExamples + "). Compare that with ~$70/lead on Google Ads (WordStream 2025) or $70\u2013$150 for bought leads: we could be charging 2,000\u20134,500x our per-lead price and still be in line with what the market charges \u2014 this is a limited-time early supporter deal. The best cost per lead for highly targeted, pre-opening venues \u2014 the easiest decision you\u2019ll make today."],
    STATE_PRICE_FAQ,
    ...LIBRARY_FAQS,
    ["Which payment methods are accepted?", "Card and ACH bank debit through Stripe checkout."],
    ["Which states can I choose for Single State?", "Single State (" + STATE_RANGE + ", or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly, priced by venues tracked in each state) covers any one of the " + STATE_COUNT + " live states: " + STATE_LIST + ". Choose your state in the pricing selector above. Each Single State subscription covers one state; pick National to get " + "all " + STATE_COUNT + "."],
    ["What is Contact Enrichment?", "An optional add-on at Stripe checkout (or anytime from your account page, prorated): monthly plans +$" + PRICE_ENRICH_STATE + "/mo Single State / +$" + PRICE_ENRICH_NATIONAL + "/mo National ($" + (PRICE_NATIONAL_MONTHLY + PRICE_ENRICH_NATIONAL) + "/mo total); annual plans +$" + fmt(PRICE_ENRICH_STATE_ANNUAL) + "/yr Single State / +$" + fmt(PRICE_ENRICH_NATIONAL_ANNUAL) + "/yr ($" + fmt(PRICE_NATIONAL_ANNUAL + PRICE_ENRICH_NATIONAL_ANNUAL) + "/yr total). Your CSV gains estimated project-budget band columns (Est. Project Budget, Budget Basis, Budget Confidence) plus best-known decision-maker columns \u2014 name, role, phone and/or email, confidence, and evidence \u2014 researched for every new lead. " + ENRICH_EXPECTATIONS],
    BUDGET_FAQ,
    ["Can I switch plans later?", "Yes. Use <a href=\"" + MANAGE_SUBSCRIPTION_URL + "\" rel=\"noopener\">Manage subscription</a> to switch between Single State and National, update your card, or cancel anytime. Contact Enrichment can be added or removed anytime from <a href=\"/account/\">your account page</a>; changes apply to your next CSV; email cadence (daily/weekly) can also be set there."],
    ["Which states does National include?", "National ($" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually, or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly) includes " + COVERAGE_LINE + ": " + STATE_LIST + ". New states are included at no extra charge as coverage expands. Subscribe directly through secure Stripe checkout."],
    SOURCE_FAQ,
    ...TRUST_FAQS,
    WHY_NOT_ALL_50_FAQ,
  ];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Pricing", "/pricing/"]]) + "<h1>Pricing</h1><p class=\"lead\">Two plans. Annual: last year + next year; monthly covers last month + current month. <strong>Limited-time launch pricing.</strong></p></div></section>\n<section><div class=\"wrap\">" + pricingCards() + '<p class="muted">Already subscribed? <a href="/account/">Add or remove Contact Enrichment</a> or <a href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">manage your subscription</a> (plan, card, invoices, cancel).</p></div></section>\n' + samplePreviewSection("See the file you get", nationalPreviewEntries(), "ALL", "all-states") + '<section id="lead-quality"><div class="wrap"><h2>Clean, labeled leads in every plan</h2><div class="grid-3"><div class="card"><h3>Pending vs. newly issued</h3><p>Every venue is labeled by status, so your team knows whether a business has applied for a license or recently received one.</p></div><div class="card"><h3>Deduplicated venues</h3><p>We remove duplicates and combine related permits for the same location, while keeping different businesses or suites separate.</p></div><div class="card"><h3>Masked free samples</h3><p>Try the file before subscribing. Free samples mask business names and withhold street addresses; paid files include full details.</p></div></div></div></section>\n' + csvColumnsSection() + '<section class="alt"><div class="wrap"><h2>Pricing FAQ</h2>' + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/pricing/", title: "Pricing – Single State & National Liquor License Leads | " + BRAND, description: "Single State from $" + PRICE_STATE_MIN + "/mo billed annually, or National $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + PRICE_NATIONAL_MONTHLY + "/mo monthly). Free sample, no login.", body,
    schemas: [breadcrumb([["Home", "/"], ["Pricing", "/pricing/"]]), faqSchema(faqs), productSchema("/pricing/")] });
}

// ---------------- Account ----------------
function accountPage() {
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Your account", "/account/"]]) +
    "<h1>Your account</h1><p class=\"lead\">Add or remove the Contact Enrichment add-on, and see your current plan. Enter the email you subscribed with and we will send you a secure sign-in link (valid 30 minutes).</p></div></section>\n" +
    '<section><div class="wrap"><div class="card account-card">' +
    '<form id="account-request" novalidate><label>Subscription email<input type="email" name="email" autocomplete="email" required placeholder="you@company.com"></label>' +
    '<div class="hp" aria-hidden="true"><label>Company website<input type="text" name="company_website" tabindex="-1" autocomplete="off"></label></div>' +
    '<button class="btn btn-primary" type="submit">Email me a sign-in link</button>' +
    '<p class="form-status" id="account-status" role="status" aria-live="polite"></p></form>' +
    '<div id="account-panel" hidden></div>' +
    '<p class="muted small">For plan changes, payment method, invoices, or cancellation, use <a href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a> (Stripe secure portal — same email).</p>' +
    "</div></div></section>";
  return layout({ path: "/account/", title: "Your account | " + BRAND, description: "Manage your " + BRAND + " subscription and Contact Enrichment add-on.", body, noindex: true, scripts: ["/account.js"] });
}


// ---------------- Terms of Service and Privacy Policy ----------------
// Source text lives in site/legal/*.md (small Markdown subset). Placeholders such
// as [LEGAL ENTITY NAME] and [DATE] are highlighted until they are filled in.
// The optional liquidated-damages and arbitration clauses are kept in the
// Markdown as HTML comments, so they are not published unless uncommented.
const LEGAL_DRAFT = true; // set to false when the documents are approved and final
function legalInline(t) {
  let h = esc(t);
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) => '<a href="' + href + '"' + (/^https?:/.test(href) && !href.includes("liquorpermitleads.com") ? ' rel="noopener"' : "") + ">" + text + "</a>");
  h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  h = h.replace(/\[([A-Z][A-Z0-9 ]+)\]/g, '<mark class="placeholder">[$1]</mark>');
  h = h.replace(/(^|[\s(>])(hello@liquorpermitleads\.com)/g, '$1<!--email_off--><a href="mailto:$2">$2</a><!--/email_off-->');
  return h;
}
function legalMarkdown(md) {
  md = md.replace(/<!--[\s\S]*?-->/g, "");
  const out = [];
  let list = null;
  let title = "";
  const closeList = () => { if (list) { out.push("</" + list + ">"); list = null; } };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    let m;
    if ((m = line.match(/^# (.+)$/))) { closeList(); title = m[1]; continue; }
    if ((m = line.match(/^## (.+)$/))) { closeList(); out.push("<h2>" + legalInline(m[1]) + "</h2>"); continue; }
    if ((m = line.match(/^### (.+)$/))) { closeList(); out.push("<h3>" + legalInline(m[1]) + "</h3>"); continue; }
    if ((m = line.match(/^[-*] (.+)$/))) { if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; } out.push("<li>" + legalInline(m[1]) + "</li>"); continue; }
    if ((m = line.match(/^\d+\. (.+)$/))) { if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; } out.push("<li>" + legalInline(m[1]) + "</li>"); continue; }
    closeList();
    out.push("<p>" + legalInline(line) + "</p>");
  }
  closeList();
  return { title, html: out.join("\n") };
}
async function legalPage(file, slug, description) {
  const md = await readFile(path.join(root, "site", "legal", file), "utf8");
  const { title, html } = legalMarkdown(md);
  const p = "/" + slug + "/";
  const draft = LEGAL_DRAFT ? '<p class="draft-banner"><strong>Draft for review.</strong> This document is not yet in effect. Highlighted placeholders will be completed before publication.</p>' : "";
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], [title, p]]) + "<h1>" + esc(title) + "</h1></div></section>\n" +
    '<section><div class="wrap"><div class="prose legal-doc">' + draft + "\n" + html + "\n</div></div></section>";
  return layout({ path: p, title: title + " | " + BRAND, description, body, nav: "",
    schemas: [breadcrumb([["Home", "/"], [title, p]]), { "@context": "https://schema.org", "@type": "WebPage", name: title, url: SITE + p, isPartOf: { "@id": SITE + "/#org" } }] });
}

// ---------------- Methodology ----------------
function methodologyPage() {
  
  const faqs = [BUDGET_FAQ, ["Are full lead lists shown on the site?", "No. Site pages show only aggregate counts and up to 5 redacted sample rows with masked business names. Full lists are delivered only to paying subscribers by email."]];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Methodology", "/methodology/"]]) + "<h1>Data &amp; methodology</h1><p class=\"lead\">How " + esc(BRAND) + " cleans, labels, and delivers liquor license leads.</p></div></section>\n" +
    '<section><div class="wrap">' +
    '<div class="prose"><h2>Daily refresh</h2><p>Every day at about 8:15 a.m. Eastern, each state list is refreshed, venues are deduplicated to one row per location (secondary/subordinate permits at the same address are merged into the primary permit; clearly different operations or suites at one address stay separate) and labeled by status, and site counts are rebuilt from the deduplicated venues. If a feed cannot be refreshed, that state keeps its last-known-good counts and is marked as such.</p><h2>Site vs. subscriber data</h2><p>The site shows only aggregate counts, top areas, permit-type breakdowns, and 5 masked sample rows per state and metro. Full rows with street addresses go only to subscribers.</p><h2>Estimated project budget</h2><p>Enriched files and free samples band every venue by estimated project size from its venue and permit type, with the basis and confidence shown per row; transfers band one step lower on a refresh assumption. ' + BUDGET_CAVEAT + '</p><h2>Pending vs. newly issued</h2><p>' + PENDING_STATE_COUNT + ' states carry pending, new, or interim-permit applications. Newly-issued states are always labeled newly issued; mixed states combine a pending subset with newly issued licenses, labeled by status.</p></div></div></section>\n<section class="alt"><div class="wrap">' + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/methodology/", title: "Data & Methodology – How the Feeds Are Cleaned and Labeled | " + BRAND, description: "How Liquor Permit Leads cleans, deduplicates, labels, and refreshes pending liquor license leads across " + STATE_COUNT + " states, with clear status labels and masked samples.", body, noindex: true,
    schemas: [breadcrumb([["Home", "/"], ["Methodology", "/methodology/"]]), faqSchema(faqs), datasetSchema(BRAND + " methodology", "Cleaning, labeling, and refresh cadence for " + STATE_COUNT + " state liquor license feeds.", "/methodology/", N.allTotal, "United States")] });
}


// ---------------- Thank you (post-checkout landing, noindex) ----------------
function thankYouPage() {
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Thank you", "/thank-you/"]]) +
    "<h1>You\u2019re subscribed \u2014 welcome aboard.</h1><p class=\"lead\">Your first lead file is on its way by email. Here\u2019s what happens next.</p></div></section>\n" +
    '<section><div class="wrap"><div class="card"><h2>What happens next</h2><ol>' +
    "<li><strong>Check your inbox.</strong> A confirmation email from <strong><!--email_off-->alerts@liquorpermitleads.com<!--/email_off--></strong> is sent right after checkout, and your first CSV lead file follows by email. If you don\u2019t see it within a few minutes, check spam/promotions and mark the sender as safe so your files land in your inbox.</li>" +
    "<li><strong>Delivery cadence.</strong> Single State gets a weekly digest every Monday; National gets a daily update only on days with new names — never a daily email with nothing new. Change cadence anytime on your account page. Files arrive about 8:15 a.m. Eastern with the newest venues in your territory \u2014 no dashboard to log into, it drops straight into any CRM or spreadsheet.</li>" +
    "<li><strong>Your window.</strong> Monthly plans cover last month + current month; annual plans include last year + next year. Every file covers the most recent period for your plan \u2014 never an empty file.</li>" +
    "</ol>" +
    '<p><a class="btn btn-primary" href="/account/">Your account</a> <a class="btn" href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a></p>' +
    '<p class="muted small">Use <a href="/account/">your account page</a> to add or remove Contact Enrichment (changes apply to your next file; you can also set daily/weekly cadence there), and <a href="' + MANAGE_SUBSCRIPTION_URL + '" rel="noopener">Manage subscription</a> (Stripe secure portal, same email) for plan changes, payment method, invoices, or cancellation.</p>' +
    '<p class="muted small">Questions or didn\u2019t get your file? Email <!--email_off--><a href="mailto:hello@liquorpermitleads.com">hello@liquorpermitleads.com</a><!--/email_off--> and we\u2019ll sort it out.</p>' +
    "</div></div></section>";
  return layout({ path: "/thank-you/", title: "Thank you \u2014 you\u2019re subscribed | " + BRAND, description: "Thanks for subscribing to " + BRAND + ". Your first lead file arrives by email, then Single State weekly Mondays / National daily only with new names.", body, noindex: true });
}

function notFoundPage() {
  return layout({ path: "/404.html", title: "Page not found | " + BRAND, description: "The page you requested was not found.", noindex: true, body: '<section class="hero"><div class="wrap"><h1>Page not found</h1><p><a href="/">Go to the homepage</a> or <a href="/states/">browse states</a>.</p></div></section>' });
}

function legacyRedirect(from, to, label) {
  const html = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + esc(label) + " has moved | " + esc(BRAND) + '</title>\n<meta name="description" content="' + esc(label) + " page has moved to " + esc(to) + ' on ' + esc(BRAND) + '.">\n' +
    '<link rel="canonical" href="' + SITE + to + '">\n<meta name="robots" content="noindex,follow">\n<meta http-equiv="refresh" content="0; url=' + to + '">\n<link rel="stylesheet" href="' + asset("styles.css") + '">\n<meta property="og:title" content="' + esc(label) + ' has moved">\n</head>\n<body><main class="wrap" style="padding:60px 0"><h1>' + esc(label) + ' has moved</h1><p>Continue to <a href="' + to + '">' + esc(label) + " on " + esc(BRAND) + "</a>.</p></main></body></html>\n";
  return html;
}


// ---------------- Buyer guides / high-intent landing pages (SEO + AI search) ----------------
const GUIDE_PAGES = [
  { path: "/how-to-find-new-restaurants-before-they-open/", label: "How to find new restaurants before they open", short: "Find new restaurants before they open" },
  { path: "/for-construction-trades/", label: "Pre-opening leads for construction, HVAC, plumbing &amp; build-out trades", short: "For construction &amp; trades" },
  { path: "/for-pos-sales/", label: "Liquor license leads for POS &amp; merchant services reps", short: "For POS &amp; merchant services" },
  { path: "/for-commercial-insurance/", label: "Pre-opening leads for commercial &amp; liquor liability insurance", short: "For commercial insurance brokers" },
  { path: "/for-liquor-distributors/", label: "New account leads for liquor distributors &amp; foodservice vendors", short: "For liquor distributors &amp; vendors" },
];
const guideLinksHtml = () => GUIDE_PAGES.map((g) => '<li><a href="' + g.path + '">' + g.short + "</a></li>").join("\n");

function guideStateTable() {
  return '<div class="table-wrap"><table><thead><tr><th>State</th><th>Feed type</th><th>Current venues</th></tr></thead><tbody>' +
    STATES.map((st) => { const d = stateData(st); return '<tr><td><a href="' + statePath(st) + '">' + esc(st.name) + " (" + st.code + ")</a></td><td>" + feedLabelFor(st) + "</td><td>" + fmt(d.count) + "</td></tr>"; }).join("\n") +
    '</tbody></table></div>\n<p class="muted small">Counts from the latest daily sync on ' + esc(genDate) + ": " + fmt(N.pendingTotal) + " pending or new applications across " + N.pendingStates + " states, plus " + fmt(N.newlyIssuedTotal) + " newly issued licenses across the issued and mixed states (" + fmt(N.allTotal) + " venues in total). Newly-issued states are always labeled newly issued; mixed-state rows are labeled pending or newly issued by status.</p>";
}
function guideStateLinks(codes) {
  const list = codes ? codes.map((c) => STATES.find((s) => s.code === c)).filter(Boolean) : STATES;
  return '<p class="muted">Browse by state: ' + list.map((st) => '<a href="' + statePath(st) + '">' + esc(st.name) + " " + esc(nounFor(st)) + "</a>").join(" · ") + ' · <a href="/states/">all ' + STATE_COUNT + ' states</a></p>';
}
function guideMetroLinks(n = 12) {
  const picks = [];
  for (const st of STATES) for (const m of st.metros.slice(0, st.code === "TX" || st.code === "CA" ? 3 : 1)) picks.push({ st, m });
  return '<p class="muted">Popular metro pages: ' + picks.slice(0, n).map(({ st, m }) => '<a href="' + metroPath(st, m) + '">' + esc(m.name) + "</a>").join(" · ") + "</p>";
}
function guideCta(note) {
  return '<section class="alt" id="get-started"><div class="wrap"><h2>See the leads for yourself</h2><p>' + (note || "Download a free redacted sample CSV, or subscribe (annual includes last year + next year; monthly covers last month + current month) and get fresh files by email (Single State weekly Mondays; National daily only with new names).") + '</p><div class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">See pricing: from $' + PRICE_STATE_MIN + "/mo Single State, $" + PRICE_NATIONAL.toFixed(2) + '/mo National billed annually</a></div>' + termsNote() + '</div></section>\n';
}
function guideLookupSection() {
  return '<section id="lookup-links"><div class="wrap"><h2>One-click lookup links on every row</h2><p>' + LOOKUP_COPY + ' Pre-opening venues often have no website, Google Business Profile, or public phone number yet, so these three links turn each filing into an actionable lead in seconds:</p>\n' +
    '<div class="grid-3">' +
    '<div class="card"><h3><code>google_search_url</code></h3><p>Searches Google for the business name, city, and state. Finds the owner\'s social profiles, concept announcements, hiring posts, and news about the opening.</p></div>' +
    '<div class="card"><h3><code>google_maps_url</code></h3><p>Opens Google Maps at the business and street address. Check build-out progress, see the neighboring businesses, and plan a drop-in visit.</p></div>' +
    '<div class="card"><h3><code>entity_lookup_url</code></h3><p>Opens the legal entity\'s listing in that state\'s business registry (Texas links straight to the Texas Comptroller franchise-tax lookup; other states use a scoped registry search). Pull the managing member or officers, who are usually the decision makers.</p></div>' +
    '</div>\n<p class="muted">Paid files include full business names, street addresses, ZIPs, and exact lookup links. The <a href="/free-sample/">free sample CSV</a> uses the same columns with business names masked and street addresses withheld.</p></div></section>\n';
}
function otherGuides(self) {
  return '<section class="alt"><div class="wrap"><h2>More guides for hospitality vendors</h2><ul>' + GUIDE_PAGES.filter((g) => g.path !== self).map((g) => '<li><a href="' + g.path + '">' + g.label + "</a></li>").join("") + "</ul></div></section>\n";
}
function guideSchemas({ path: p, title, description, type, faqs, crumbs }) {
  return [
    breadcrumb(crumbs),
    { "@context": "https://schema.org", "@type": type, "@id": SITE + p + "#" + type.toLowerCase(), headline: title, name: title, description, url: SITE + p,
      mainEntityOfPage: { "@type": "WebPage", "@id": SITE + p }, inLanguage: "en-US", dateModified: DATA.generatedAt,
      author: { "@id": SITE + "/#org" }, publisher: { "@id": SITE + "/#org" }, image: SITE + "/og-image.png",
      about: ["pending liquor license applications", "pre-opening restaurant leads", "hospitality sales leads"] },
    { "@context": "https://schema.org", "@type": "WebPage", "@id": SITE + p, url: SITE + p, name: title, description, isPartOf: { "@type": "WebSite", "@id": SITE + "/#website", url: SITE + "/", name: BRAND }, publisher: { "@id": SITE + "/#org" }, dateModified: DATA.generatedAt },
    faqSchema(faqs),
    productSchema(p),
  ];
}

// 1. How to find new restaurants before they open
function howToFindPage() {
  const p = "/how-to-find-new-restaurants-before-they-open/";
  const title = "How to Find New Restaurants Before They Open | " + BRAND;
  const description = "Get a ready-to-use list of new restaurants, bars, hotels, and stores opening soon from " + BRAND + ": " + fmt(N.pendingTotal) + " pending liquor license applications tracked across " + STATE_COUNT + " states, with a step-by-step outreach workflow.";
  const faqs = [
    ["How can I find new restaurants before they open?", "The earliest signal is usually a liquor license application. Restaurants, bars, and stores that plan to sell alcohol apply for a license often months before opening day — in slower and quota markets, 6–9 months or more. " + BRAND + " tracks those pending applications across " + STATE_COUNT + " states, cleans them, and delivers them as a CSV by email (Single State weekly Mondays; National daily only with new names), so vendors can reach new venues while they are still building out and choosing suppliers."],
    ["How far ahead of opening are liquor license applications filed?", "Timing varies by state and by how quickly an application is reviewed, but pending applications commonly appear months before a venue opens — 6–9+ months in slower and quota markets like New York, California, and Pennsylvania, and as little as 30–45 days in fast states like Texas. That window is when owners are allocating build-out budgets and choosing POS systems, insurance, distributors, equipment, and other long-lead vendors, so early sellers can win pre-commitments on best terms."],
    ["How many pending liquor license applications are there right now?", "As of " + genDate + ", " + BRAND + " tracks " + fmt(N.pendingTotal) + " pending or new applications across " + PENDING_STATE_NAMES + " and the mixed states, plus " + fmt(N.newlyIssuedTotal) + " newly issued licenses across the issued and mixed states."],
    ["How do I contact a new restaurant that has no website yet?", "Each subscriber row includes three one-click links: a Google Search for the business name and city, a Google Maps search for the street address, and a State LLC / Entity Lookup for the legal entity. Use the entity lookup to find the owner or managing member, then reach out by phone, email, LinkedIn, direct mail to the site address, or a drop-in visit during the build-out."],
    ["Which states are covered?", STATE_COUNT + " states: " + STATES.map((s) => s.name + " (" + s.code + ")").join(", ") + "."],
    ["What does it cost?", "Single State is " + STATE_RANGE + " by state (priced by venues tracked, last year + next year included) or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly for any one of the " + STATE_COUNT + " live states. National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr) or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly for all " + STATE_COUNT + " states. Monthly covers last month + current month. Limited-time launch pricing; pricing could change at any time and will increase after launch. A free redacted sample is available at " + SITE + "/free-sample/."],
  ];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Find new restaurants before they open", p]]) +
    '<div class="eyebrow"><span class="dot"></span> Guide · live data synced ' + esc(genDate) + "</div>\n<h1>How to find new restaurants before they open</h1>\n" +
    '<p class="lead">Most new restaurants, bars, hotels, grocery and liquor stores, and event venues file a liquor license application months before opening day. Get our ready-to-use list of these venues and start reaching out while they are still choosing vendors. ' + esc(BRAND) + " currently tracks <strong>" + fmt(N.pendingTotal) + " pending or new applications</strong> across " + PENDING_STATE_COUNT + " states, plus <strong>" + fmt(N.newlyIssuedTotal) + " newly issued licenses</strong> across the issued and mixed states.</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">See pricing</a></div></div></section>\n\n' +
    '<section><div class="wrap prose"><h2>Why liquor license filings are the earliest signal</h2>' +
    "<p>By the time a new restaurant shows up on Google Maps, Yelp, or a delivery app, it has usually already chosen its POS system, insurance broker, beverage distributors, kitchen equipment supplier, and payment processor. The vendors who win those accounts are the ones who show up during the build-out.</p>" +
    "<p>A liquor license application is filed early because the venue cannot legally sell alcohol without it, and review takes time. That makes pending applications a leading indicator: commonly months ahead of opening, and 6–9+ months in slower/quota markets. Other signals arrive later:</p>" +
    '<div class="table-wrap"><table><thead><tr><th>Signal</th><th>Typical timing</th><th>Limitation</th></tr></thead><tbody>' +
    "<tr><td>Liquor Permit Leads list</td><td>Often months before opening; 6–9+ months in slower/quota markets</td><td>Venues that apply for liquor licenses; not every new restaurant</td></tr>" +
    "" +
    "<tr><td>Google Maps / Yelp listing</td><td>Around or after opening</td><td>Competitors see it at the same time</td></tr>" +
    "<tr><td>Grand opening announcements</td><td>Opening week</td><td>Vendor decisions are usually already made</td></tr>" +
    "</tbody></table></div></div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>Current filings by state</h2>' + guideStateTable() + "</div></section>\n\n" +
    '<section><div class="wrap prose"><h2>Step-by-step: turn our lead list into meetings</h2><ol>' +
    "<li><strong>Get the list from Liquor Permit Leads.</strong> Start with our free sample, then subscribe to the state you sell in (weekly digest Mondays), or National for all " + STATE_COUNT + " states (daily only with new names). A fresh CSV arrives by email, normalized into one set of columns.</li>" +
    "<li><strong>Filter to your ideal customer.</strong> Use the permit type column to focus on restaurants, bars, hotels, or retail stores, and the city or county columns to match your territory.</li>" +
    "<li><strong>Spot what is new.</strong> Compare today's file with yesterday's (or sort by the date column where available) to find newly filed applications first.</li>" +
    "<li><strong>Identify the owner.</strong> Click <code>entity_lookup_url</code> to open the legal entity in its state business registry and find the managing member, officers, or registered agent.</li>" +
    "<li><strong>Research the concept.</strong> Click <code>google_search_url</code> for social profiles, hiring posts, and opening announcements, and <code>google_maps_url</code> to see the location and build-out progress.</li>" +
    "<li><strong>Reach out early and often.</strong> Send direct mail to the site address, drop in during construction, or call or email the owner. Follow up as the opening date gets closer.</li>" +
    "<li><strong>Track outcomes.</strong> Log each lead in your CRM with the application status so you know when the license is approved and the venue is close to opening.</li>" +
    "</ol></div></section>\n\n" +
    guideLookupSection() +
    '<section class="alt"><div class="wrap"><h2>Who uses pre-opening restaurant leads</h2><div class="grid-3">' +
    '<div class="card"><h3><a href="/for-construction-trades/">Construction &amp; build-out trades</a></h3><p>GCs, HVAC, plumbing, electrical, remodeling, design, and landscaping are hired while the venue is being built — get specified before the bid set.</p></div>' +
    '<div class="card"><h3><a href="/for-pos-sales/">POS &amp; merchant services</a></h3><p>New venues choose a POS and payment processor before opening day. Reach them while they are comparing options.</p></div>' +
    '<div class="card"><h3><a href="/for-commercial-insurance/">Commercial insurance brokers</a></h3><p>Liquor liability, general liability, property, and workers\' comp are usually bound before opening, and many landlords require proof of coverage.</p></div>' +
    '<div class="card"><h3><a href="/for-liquor-distributors/">Distributors &amp; foodservice vendors</a></h3><p>New on-premise accounts set up suppliers early. Be the first rep to introduce your portfolio.</p></div>' +
    '</div></div></section>\n\n' +
    guideCta() +
    '<section><div class="wrap"><h2>Frequently asked questions</h2>' + faqHtml(faqs) + guideStateLinks() + guideMetroLinks() + "</div></section>\n" +
    otherGuides(p);
  return layout({ path: p, title, description, body, nav: "",
    schemas: guideSchemas({ path: p, title, description, type: "Article", faqs, crumbs: [["Home", "/"], ["Find new restaurants before they open", p]] }) });
}

// Shared builder for the three audience pages
function audiencePage(cfg) {
  const p = cfg.path;
  const faqs = cfg.faqs();
  const title = cfg.title;
  const description = cfg.description();
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], [cfg.crumb, p]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(cfg.eyebrow) + " · live data synced " + esc(genDate) + "</div>\n<h1>" + cfg.h1 + "</h1>\n" +
    '<p class="lead">' + cfg.lead() + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">See pricing</a></div>\n' +
    '<div class="kpis"><div class="kpi"><b>' + fmt(N.pendingTotal) + "</b><span>pending or new applications (" + PENDING_STATE_COUNT + " states)</span></div><div class=\"kpi\"><b>" + fmt(N.newlyIssuedTotal) + "</b><span>newly issued licenses (issued &amp; mixed states)</span></div><div class=\"kpi\"><b>" + STATE_COUNT + "</b><span>states covered</span></div><div class=\"kpi\"><b>3</b><span>one-click lookup links per row</span></div></div></div></section>\n\n" +
    '<section><div class="wrap prose">' + cfg.body() + "</div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>Current filings by state</h2>' + guideStateTable() + "</div></section>\n\n" +
    guideLookupSection() +
    guideCta(cfg.ctaNote) +
    '<section><div class="wrap"><h2>' + esc(cfg.crumb) + " FAQ</h2>" + faqHtml(faqs) + guideStateLinks(cfg.stateCodes) + guideMetroLinks() + "</div></section>\n" +
    otherGuides(p);
  return layout({ path: p, title, description, body, nav: "",
    schemas: guideSchemas({ path: p, title, description, type: "WebPage", faqs, crumbs: [["Home", "/"], [cfg.crumb, p]] }) });
}

const stCount = (c) => fmt(stateData(STATES.find((s) => s.code === c)).count);

function posPage() {
  return audiencePage({
    path: "/for-pos-sales/", crumb: "For POS & merchant services", eyebrow: "For POS & merchant services reps",
    title: "POS & Merchant Services Leads: New Restaurants Before They Open | " + BRAND,
    description: () => "Pre-opening restaurant and bar leads for POS and merchant services reps from pending liquor license applications in " + STATE_COUNT + " states: " + fmt(N.pendingTotal) + " pending filings now. CSV by email with one-click owner lookup links.",
    h1: "Pre-opening leads for POS &amp; merchant services reps",
    lead: () => "New restaurants and bars pick a POS system and payment processor before opening day, and they rarely switch soon after. Pending liquor license applications show you who is opening, often months ahead — while POS, payments, and opening budgets are still uncommitted. Right now there are <strong>" + fmt(N.pendingTotal) + " pending or new applications</strong> across " + PENDING_STATE_COUNT + " states, plus <strong>" + fmt(N.newlyIssuedTotal) + " newly issued licenses</strong> across the issued and mixed states.",
    body: () => "<h2>Why timing decides POS deals</h2>" +
      "<p>A POS decision touches everything a new venue does: menus, online ordering, kitchen printers, inventory, gift cards, payroll, and card processing rates. Once the system is installed and staff are trained, switching is painful, so the first rep to have a real conversation often wins a multi-year account.</p>" +
      "<p>Pending liquor license applications are filed early in the opening process, commonly months before the doors open. That is when owners are comparing POS demos, negotiating processing rates, and setting up hardware — before the budget is committed.</p>" +
      "<h2>A daily workflow for POS and payments reps</h2><ol>" +
      "<li><strong>Work the fresh file.</strong> Single State arrives weekly on Mondays; National daily only with new names. Filter the New Cohort column to find newly filed applications in your territory.</li>" +
      "<li><strong>Prioritize full-service concepts.</strong> Use permit type to separate restaurants, bars, and hotels from retail stores. For example, Texas currently lists " + stCount("TX") + " pending applications, and California lists " + stCount("CA") + ".</li>" +
      "<li><strong>Find the decision maker.</strong> Click <code>entity_lookup_url</code> to open the legal entity in its state business registry and note the managing member or officers.</li>" +
      "<li><strong>Qualify the concept.</strong> Use <code>google_search_url</code> to check whether it is a new independent, a second location, or a franchise, and <code>google_maps_url</code> to see the site and plan a visit.</li>" +
      "<li><strong>Show up during the build-out.</strong> Drop in while contractors are on site, leave a one-page offer, or mail a demo invite to the site address.</li>" +
      "<li><strong>Follow up through opening.</strong> Keep the lead in your pipeline and check back as the application moves toward approval.</li>" +
      "</ol>" +
      "<h2>What makes these leads different from buying a list</h2>" +
      "<p>Static business lists show venues that are already open and already under contract. Pre-opening permit filings show venues before they have chosen a vendor, and the daily refresh means you see new filings soon after they appear. Every row is normalized across states, with plain-English permit types and the three one-click lookup links.</p>",
    ctaNote: "Download a free redacted sample CSV to see the columns, or subscribe and get new pre-opening POS prospects by email.",
    faqs: () => [
      ["How do POS reps find restaurants before they open?", "By watching pending liquor license applications. Restaurants and bars that plan to sell alcohol apply for a liquor license early, commonly months before opening (6–9+ months in slower/quota markets), which is when they are choosing a POS and payment processor and can still pre-commit on best terms. " + BRAND + " delivers those filings daily as a CSV for " + STATE_COUNT + " states."],
      ["How many pre-opening leads are available?", "As of " + genDate + " there are " + fmt(N.pendingTotal) + " pending or new applications across " + PENDING_STATE_NAMES + " and the mixed states, and " + fmt(N.newlyIssuedTotal) + " newly issued licenses across the issued and mixed states."],
      ["Do the leads include owner contact details?", "Rows include the business or legal name, street address, and phone where available. Each row also has one-click Google Search, Google Maps, and State LLC / Entity Lookup links so reps can identify the owner or managing member."],
      ["Can I filter by restaurant versus retail?", "Yes. Each row has a permit type code and a plain-English permit type, so you can focus on restaurants, bars, and hotels or include grocery and liquor stores."],
      ["How much does it cost?", "Single State is " + STATE_RANGE + " by state (priced by venues tracked, last year + next year included) or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly for any one of the " + STATE_COUNT + " live states. National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr) or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly for all " + STATE_COUNT + " states. Monthly covers last month + current month. Limited-time launch pricing; pricing could change at any time and will increase after launch."],
    ],
  });
}

function insurancePage() {
  return audiencePage({
    path: "/for-commercial-insurance/", crumb: "For commercial insurance brokers", eyebrow: "For hospitality & liquor liability brokers",
    title: "Commercial & Liquor Liability Insurance Leads: New Bars & Restaurants | " + BRAND,
    description: () => "Pre-opening leads for hospitality, liquor liability, and commercial insurance brokers from pending liquor license applications in " + STATE_COUNT + " states: " + fmt(N.allTotal) + " venues tracked. CSV by email with one-click owner lookup links.",
    h1: "Pre-opening leads for commercial &amp; liquor liability insurance brokers",
    lead: () => "A new bar or restaurant needs liquor liability, general liability, property, and workers' compensation coverage before it opens, and landlords and lenders often require proof of insurance. Pending liquor license applications flag those venues early. " + esc(BRAND) + " currently tracks <strong>" + fmt(N.allTotal) + " venues</strong> across " + STATE_COUNT + " states.",
    body: () => "<h2>New liquor license applicants are new insurance buyers</h2>" +
      "<p>Applying for a liquor license is a clear sign that a business will soon need coverage for alcohol service. Many states and landlords expect liquor liability coverage, and a new operator also needs general liability, commercial property, business interruption, workers' compensation, and often commercial auto or umbrella policies.</p>" +
      "<p>Pending applications commonly appear months before opening — 6–9+ months in slower/quota markets — which gives a broker time to quote, compare carriers, and bind coverage while the operator's budget is still being allocated. Newly issued licenses point to venues that have just been approved and are opening or newly open; mixed-state pending subsets are applicants already in process or operating.</p>" +
      "<h2>A prospecting workflow for hospitality brokers</h2><ol>" +
      "<li><strong>Pull the file.</strong> A fresh CSV arrives weekly on Mondays for your state, or daily (new names only) for all " + STATE_COUNT + " states on National.</li>" +
      "<li><strong>Segment by risk type.</strong> Use the permit type column to separate bars and taverns, restaurants, hotels, caterers, and retail liquor or grocery stores, since each has a different coverage profile.</li>" +
      "<li><strong>Find the owner or principal.</strong> Click <code>entity_lookup_url</code> to open the legal entity in its state business registry and identify the managing member or officers.</li>" +
      "<li><strong>Learn about the operation.</strong> Use <code>google_search_url</code> to see the concept, hours, and entertainment plans, and <code>google_maps_url</code> to confirm the location and neighboring exposures.</li>" +
      "<li><strong>Reach out before opening.</strong> Mail a quote offer to the site address, call or email the owner, or stop by during the build-out.</li>" +
      "<li><strong>Renew and cross-sell.</strong> Track the opening date so you can revisit coverage as the business grows.</li>" +
      "</ol>" +
      "<h2>Coverage today</h2>" +
      "<p>New York currently lists " + stCount("NY") + " pending applications, Virginia " + stCount("VA") + ", Pennsylvania " + stCount("PA") + ", and Texas " + stCount("TX") + ". Colorado (" + stCount("CO") + ") and Missouri (" + stCount("MO") + ") list newly issued licenses. See the state table below for all " + STATE_COUNT + " states.</p>",
    ctaNote: "Download a free redacted sample CSV, or subscribe to get new liquor license applicants in your territory by email.",
    faqs: () => [
      ["How do insurance brokers find new bars and restaurants that need coverage?", "Pending liquor license applications are an early signal that a venue will soon serve alcohol and need liquor liability and commercial coverage. " + BRAND + " tracks those filings across " + STATE_COUNT + " states and delivers them daily as a CSV."],
      ["Why reach out before the venue opens?", "Coverage is usually bound before opening, and landlords and lenders often require proof of insurance. Pending applications commonly appear months before opening, giving brokers time to quote and bind before the budget is spoken for."],
      ["Which states are included?", STATES.map((s) => s.name).join(", ") + ". Colorado, Missouri, Florida, Tennessee, and New Jersey are newly-issued feeds; Arizona, Illinois (Chicago), and Michigan combine a pending subset with newly issued licenses."],
      ["How do I find the owner of a new venue?", "Each row includes a State LLC / Entity Lookup link for the legal entity, plus Google Search and Google Maps links for the business name and address."],
      ["What does it cost?", "Single State is " + STATE_RANGE + " by state (priced by venues tracked, last year + next year included) or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly for any one of the " + STATE_COUNT + " live states. National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr) or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly for all " + STATE_COUNT + " states. Monthly covers last month + current month. Limited-time launch pricing; pricing could change at any time and will increase after launch."],
    ],
  });
}

function distributorPage() {
  return audiencePage({
    path: "/for-liquor-distributors/", crumb: "For liquor distributors & vendors", eyebrow: "For distributors, breweries, wineries & foodservice vendors",
    title: "New Account Leads for Liquor Distributors, Breweries & Foodservice Vendors | " + BRAND,
    description: () => "New on-premise and retail account leads for alcohol distributors, breweries, wineries, and foodservice vendors from pending liquor license applications in " + STATE_COUNT + " states: " + fmt(N.allTotal) + " venues tracked daily.",
    h1: "New account leads for liquor distributors, breweries, wineries &amp; foodservice vendors",
    lead: () => "New bars, restaurants, and stores set up their suppliers before opening day. Pending liquor license applications show you those new accounts early, often months ahead — before opening lists, draft lineups, and first orders are committed. " + esc(BRAND) + " currently tracks <strong>" + fmt(N.allTotal) + " venues</strong> across " + STATE_COUNT + " states, delivered as a CSV by email — Single State weekly Mondays, National daily only with new names.",
    body: () => "<h2>Win the new account before it opens</h2>" +
      "<p>A new on-premise account builds its first beer, wine, and spirits list, picks foodservice suppliers, and sets delivery schedules during the build-out. The distributor or vendor who introduces themselves first has the best chance of getting on that opening order and staying on the regular delivery route.</p>" +
      "<p>Pending liquor license applications are commonly filed months before opening, and 6–9+ months ahead in slower/quota markets, while beverage programs and opening terms are still negotiable. In newly-issued states, the leads point to accounts that have just been approved; mixed-state pending subsets point to applicants already in process.</p>" +
      "<h2>A route-planning workflow for distributor and vendor reps</h2><ol>" +
      "<li><strong>Get the file for your territory.</strong> Choose Single State for one state or National for " + "all " + STATE_COUNT + ". Filter by county or city to match each rep's route.</li>" +
      "<li><strong>Split on-premise and off-premise.</strong> Use the permit type column to separate restaurants, bars, and hotels from grocery, convenience, and liquor stores.</li>" +
      "<li><strong>Identify the buyer.</strong> Click <code>entity_lookup_url</code> to open the legal entity in its state business registry and find the owner, managing member, or officers.</li>" +
      "<li><strong>Understand the concept.</strong> Use <code>google_search_url</code> to see the cuisine, price point, and whether it is part of a group, and <code>google_maps_url</code> to place it on your route.</li>" +
      "<li><strong>Make first contact.</strong> Drop in during construction, mail a portfolio or tasting invite to the site address, or call the owner.</li>" +
      "<li><strong>Follow up at opening.</strong> Check back as the license moves toward approval so your products are on the opening menu and shelves.</li>" +
      "</ol>" +
      "<h2>Also useful for breweries, wineries, and foodservice vendors</h2>" +
      "<p>Craft breweries and wineries looking for new draft or by-the-glass placements, and foodservice vendors selling produce, linens, disposables, or kitchen equipment, can use the same daily filings to find new accounts before competitors do. Pennsylvania currently lists " + stCount("PA") + " pending applications, Washington " + stCount("WA") + " new applications from the last 30 days, and Connecticut " + stCount("CT") + ".</p>",
    ctaNote: "Download a free redacted sample CSV, or subscribe to get new accounts in your territory by email.",
    faqs: () => [
      ["How can distributors find new bar and restaurant accounts?", "Pending liquor license applications show which venues are preparing to open and sell alcohol, commonly months ahead, while opening terms are still negotiable. " + BRAND + " tracks those filings across " + STATE_COUNT + " states and delivers them daily as a CSV."],
      ["Can I filter leads by county or route?", "Yes. Every row includes state, city, county or area, and ZIP where available, so reps can filter to their territory in a spreadsheet or CRM."],
      ["Does it include retail stores as well as bars and restaurants?", "Yes. Permit types cover on-premise venues such as restaurants, bars, and hotels, and off-premise retailers such as grocery and liquor stores. Use the permit type column to separate them."],
      ["How do I find the owner of a new account?", "Each row includes a State LLC / Entity Lookup link for the legal entity, plus Google Search and Google Maps links for the business name and address."],
      ["What does it cost?", "Single State is " + STATE_RANGE + " by state (priced by venues tracked, last year + next year included) or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly for any one of the " + STATE_COUNT + " live states. National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr) or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly for all " + STATE_COUNT + " states. Monthly covers last month + current month. Limited-time launch pricing; pricing could change at any time and will increase after launch."],
    ],
  });
}

function constructionPage() {
  return audiencePage({
    path: "/for-construction-trades/", crumb: "For construction & build-out trades", eyebrow: "For GCs, HVAC, plumbing, electrical, remodeling, design & landscaping",
    title: "Pre-Opening Restaurant Leads for Construction, HVAC, Plumbing & Build-Out Trades | " + BRAND,
    description: () => "New restaurant, bar, hotel, and store build-out leads for general contractors, HVAC, plumbing, electrical, remodeling, design, architecture, and landscaping firms, from pending liquor license applications in " + STATE_COUNT + " states: " + fmt(N.allTotal) + " venues tracked daily.",
    h1: "Pre-opening build-out leads for construction &amp; infrastructure trades",
    lead: () => "Before a new restaurant or bar opens, somebody builds it: general contractor, HVAC, plumbing, electrical, remodeling, design and architecture, landscaping, signage, kitchen equipment, electronics. Pending liquor license applications flag those projects early — commonly months before opening, while build-out budgets are still being allocated and trades are still being hired. " + esc(BRAND) + " tracks <strong>" + fmt(N.allTotal) + " venues</strong> across " + STATE_COUNT + " states, delivered as one clean CSV by email — Single State weekly Mondays, National daily only with new names.",
    body: () => "<h2>Why permit filings beat bid boards and drive-bys</h2>" +
      "<p>By the time construction is visible from the street, the GC is usually hired and the major trades are spoken for. A liquor license application is filed earlier in the sequence — the operator has a location and funding, but the build-out team is often still being assembled. That is the window where a contractor, HVAC or plumbing firm, remodeler, designer, or landscaper can get specified instead of competing on a finished bid set.</p>" +
      "<p>Venues come in every format: standalone buildings, shopping-center bays, hotel restaurants, grocery and liquor stores, event spaces. Each one needs the full stack of build-out work, and each filing is a project with an address, a concept, and a timeline.</p>" +
      "<h2>Regional crews, national sellers</h2>" +
      "<p>Most trades are regional — you serve a metro or a state, not the country. That is what the Single State plan is for: priced by the venues tracked in your state, last year + next year included on annual. If you sell equipment, design, or services across state lines, National puts all " + STATE_COUNT + " states in one file at the best per-lead price we offer.</p>" +
      "<h2>A daily workflow for build-out trades</h2><ol>" +
      "<li><strong>Start with the morning file.</strong> Filter by city or county to your service radius and by permit type to restaurants, bars, hotels, or retail.</li>" +
      "<li><strong>Spot the newest filings.</strong> Sort by date or compare with yesterday\u2019s file — the newest applications are the projects furthest from hiring.</li>" +
      "<li><strong>Identify the operator.</strong> Click <code>entity_lookup_url</code> for the legal entity and its principals; use <code>google_maps_url</code> to see the site, center, and neighboring tenants.</li>" +
      "<li><strong>Get in before the bid set.</strong> Mail a capabilities sheet to the site address, drop in, or call the owner while scope and budget are still forming.</li>" +
      "<li><strong>Track to opening.</strong> Follow status changes in each file so follow-ups land as the project moves toward construction and opening.</li></ol>" +
      "<h2>Build-out leads delivered to your team</h2>" +
      "<p>We provide a clean, deduplicated list across " + STATE_COUNT + " states in one format, with every venue labeled by status, so you can hand it straight to your business development team. At limited-time launch pricing, your team can get a month of leads for less than the cost of a few hours of their time.</p>",
    ctaNote: "Download a free redacted sample for your state, or subscribe and see new build-out projects in your territory by email.",
    faqs: () => [
      ["How do contractors find new restaurant build-outs before construction starts?", "Pending liquor license applications are filed early in an opening — commonly months ahead, 6–9+ months in slower/quota markets — when the operator has a location but build-out trades are often still being hired. " + BRAND + " delivers those filings daily across " + STATE_COUNT + " states."],
      ["Which trades use these leads?", "General contractors and construction services, HVAC, plumbing, electrical, remodeling, design and architecture firms, landscaping, signage, kitchen and hood equipment, refrigeration, flooring, and security/electronics installers — plus operations vendors like POS, distributors, and insurance brokers."],
      ["I only work in one state. Is there a regional plan?", "Yes. Single State covers any one of the " + STATE_COUNT + " live states, priced by venues tracked in that state, with the last year + next year included on annual billing. Sell across state lines? National covers all " + STATE_COUNT + " states in one file."],
      ["How do I find the owner or operator?", "Each row includes business/legal name and premises address, plus one-click Google Search, Google Maps, and State LLC / Entity Lookup links to identify the principals. Optional Contact Enrichment adds best-known decision-maker name, role, phone and/or email."],
      ["What does it cost?", "Single State is " + STATE_RANGE + " by state (priced by venues tracked, last year + next year included) or $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/mo monthly. National is $" + PRICE_NATIONAL.toFixed(2) + "/mo billed annually ($" + fmt(PRICE_NATIONAL_ANNUAL) + "/yr) or $" + PRICE_NATIONAL_MONTHLY + "/mo monthly for all " + STATE_COUNT + " states. Limited-time launch pricing; pricing could change at any time and will increase after launch."],
    ],
  });
}

async function write(rel, content) {
  const f = path.join(dist, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await write("index.html", homePage());
await write("states/index.html", statesIndexPage());
let stateCount = 0, metroCount = 0;
for (const st of STATES) {
  if (!DATA.states[st.code]) console.warn("warning: no data for " + st.code);
  await write("states/" + st.slug + "/index.html", statePage(st));
  stateCount++;
  for (const m of st.metros) {
    await write("states/" + st.slug + "/" + m.slug + "/index.html", metroPage(st, m));
    metroCount++;
  }
}
await write("free-sample/index.html", freeSamplePage());
await write("pricing/index.html", pricingPage());
await write("account/index.html", accountPage());
await write("thank-you/index.html", thankYouPage());
await write("methodology/index.html", methodologyPage());
await write("terms/index.html", await legalPage("terms.md", "terms", "Terms of Service for Liquor Permit Leads: license terms, permitted and prohibited uses, outreach responsibilities, subscription renewal, cancellation, and refunds."));
await write("privacy/index.html", await legalPage("privacy.md", "privacy", "Privacy Policy for Liquor Permit Leads: what information we collect from sample requests and subscribers, how we use and share it, retention, and your privacy choices."));
await write("how-to-find-new-restaurants-before-they-open/index.html", howToFindPage());
await write("for-construction-trades/index.html", constructionPage());
await write("for-pos-sales/index.html", posPage());
await write("for-commercial-insurance/index.html", insurancePage());
await write("for-liquor-distributors/index.html", distributorPage());
await write("404.html", notFoundPage());

// Backwards-compatible legacy Texas routes
const tx = STATES[0];
const redirects = [];
for (const m of tx.metros.filter((x) => x.legacy)) {
  const slug = m.legacy.replace(/\//g, "");
  redirects.push("/" + slug + "/ " + metroPath(tx, m) + " 301");
  redirects.push("/" + slug + " " + metroPath(tx, m) + " 301");
}
redirects.push("/texas-statewide/ " + statePath(tx) + " 301");
redirects.push("/texas-statewide " + statePath(tx) + " 301");
redirects.unshift("https://www.liquorpermitleads.com/* https://liquorpermitleads.com/:splat 301");
await write("_redirects", redirects.join("\n") + "\n");

for (const f of ["styles.css", "preview.js", "states.js", "lead-form.js", "account.js", "nav.js"]) await cp(path.join(root, "site", f), path.join(dist, f));
// Publish copies only; internal sync files retain the metadata needed for collection.
function publicCopy(value) {
  if (Array.isArray(value)) return value.map(publicCopy);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (["source", "sourceMeta", "sourceName", "sourceUrl", "agency", "agencyShort", "agencyUrl", "acronym", "datasetId"].includes(k)) continue;
      out[cleanDisplayText(k)] = publicCopy(v);
    }
    return out;
  }
  if (typeof value === "string") return cleanDisplayText(value);
  return value;
}
await write("data/states-summary.json", JSON.stringify(publicCopy(DATA), null, 2) + "\n");
if (LEGACY) {
  const pub = publicCopy(LEGACY);
  if (LEGACY.source && LEGACY.source.sourceUpdatedAt) pub.updatedAt = LEGACY.source.sourceUpdatedAt;
  await write("data/public-summary.json", JSON.stringify(pub, null, 2) + "\n");
}

const today = DATA.generatedAt.slice(0, 10);
await write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + pages.map((p) => "  <url><loc>" + SITE + p.path + "</loc><lastmod>" + today + "</lastmod></url>").join("\n") + "\n</urlset>\n");
await write("robots.txt", "User-agent: *\nAllow: /\nDisallow: /api/\n\n# Search engine crawlers\nUser-agent: Googlebot\nAllow: /\nDisallow: /api/\n\nUser-agent: Bingbot\nAllow: /\nDisallow: /api/\n\n# AI search crawlers are welcome to index public pages\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nSitemap: " + SITE + "/sitemap.xml\n");

const CSV_COLS_TEXT = [
  ["State", "Two-letter state code"], ["Record ID", "Record or license number"], ["Business / Legal Name", "Business, legal entity, or trade name on the filing"], ["DBA / Trade Name", "Trade name where listed separately"],
  ["Street Address", "Premises street address"], ["City", "Premises city"], ["County / Area", "County or local area"], ["ZIP", "ZIP code where available"],
  ["Permit Type Code", "Permit or license type code"], ["Permit Type", "Plain-English permit type"], ["Status", "Application or license status"], ["Feed Type", "Pending application, new application, or newly issued license"],
  ["Date", "Filing, status, or issue date where available"], ["Phone", "Phone number where available"],
  ["google_search_url", "One-click Google Search for the business name, city, and state"], ["google_maps_url", "One-click Google Maps search for the business and street address"],
  ["entity_lookup_url", "One-click State LLC / Entity Lookup for the legal entity in that state's business registry (Texas links directly to the Texas Comptroller franchise-tax lookup; other states use a scoped registry search)"],
];
const STATE_CODES_ORDERED = ["TX", "CA", "NY", "IL", "PA", "OH", "NC", "MI", "NJ", "VA", "WA", "AZ", "TN", "IN", "CO", "MO", "FL", "CT"].map((c) => STATES.find((s) => s.code === c)).filter(Boolean);
const factsBlock = "## Key facts\n\n" +
  "- Name: " + BRAND + " (" + TARGET_DOMAIN + ")\n" +
  "- What it is: a B2B lead-list subscription tracking pending liquor license and permit applications (newly issued licenses where that is what is available) across " + STATE_COUNT + " states \u2014 clean lead lists.\n" +
  "- Coverage: exactly " + STATE_COUNT + " states: " + STATE_CODES_ORDERED.map((s) => s.name + " (" + s.code + ")").join(", ") + " \u2014 " + NATIONAL_COVERAGE_LINE + ".\n" +
  "- Why not all 50 states: in most remaining states a dependable daily feed would mean fragile, manual collection for comparatively few added leads, and maintaining it would force higher prices. States are added when a reliable feed can be maintained, and National subscribers get new states included at no extra charge.\n" +
  "- Pending-application states (9): TX, CA, NY, PA, WA, VA, CT, IN, OH. Washington lists new applications from the last 30 days.\n" +
  "- Newly issued license states (3): CO, MO, FL. Florida refreshes weekly. These are newly issued licenses, never pending applications.\n" +
  "- Mixed states (3): AZ (interim permits + newly issued), IL/Chicago (pending applications + newly issued), MI (conditional licenses + newly appearing licenses), labeled by status.\n" +
  "- Live counts as of " + genDate + ": " + fmt(N.pendingTotal) + " pending/new applications; " + fmt(N.newlyIssuedTotal) + " newly issued licenses; " + fmt(N.allTotal) + " venues total.\n" +
  "- Data: new liquor license applications and newly issued licenses, deduplicated and delivered as CSV.\n" +
  "- Refresh: daily, about 8:15 a.m. Eastern.\n" +
  "- Delivery: CSV by email — Single State weekly digest Mondays; National daily only on days with new names (never an empty daily email); cadence changeable on /account/.\n" +
  "- Pricing (limited-time launch pricing, early supporter deal; could change at any time, will increase after launch): Annual paid upfront includes last year + next year \u2014 Single State " + STATE_RANGE + " by state (priced by venues tracked: " + STATE_PRICE_EXAMPLES + "; any one of the " + STATE_COUNT + " live states); National $" + PRICE_NATIONAL.toFixed(2) + "/month billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/year (annual 50% below monthly, " + NATIONAL_COVERAGE_LINE + "). Monthly covers last month + current month \u2014 Single State $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/month by state; National $" + PRICE_NATIONAL_MONTHLY + "/month; full library (last year) as a one-time add-on at checkout ($" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " by state / $" + PRICE_LIBRARY_NATIONAL + " national, under 1\u00a2/venue nationally). " + BREAKOUT_LINE + ". Optional Contact Enrichment: +$" + PRICE_ENRICH_STATE + "/month state / +$" + PRICE_ENRICH_NATIONAL + "/month national on monthly plans, +$" + fmt(PRICE_ENRICH_STATE_ANNUAL) + "/year / +$" + fmt(PRICE_ENRICH_NATIONAL_ANNUAL) + "/year on annual plans, for estimated project-budget band columns (Est. Project Budget, Budget Basis, Budget Confidence; " + BUDGET_CAVEAT + ") plus best-known decision-maker name, role, phone and/or email, confidence, and evidence columns. " + ENRICH_EXPECTATIONS + " Two plans, cancel anytime. National works out to " + NAT_PER_LEAD + " per new lead annual (" + NAT_PER_LEAD_MONTHLY + " monthly) vs ~$70\u2013$150/lead in other channels.\n" +
  "- " + NEW_LEADS_FOOTNOTE + " " + RENEWAL_FOOTNOTE + "\n" +
  "- Free sample: " + SITE + "/free-sample/ (redacted sample list by email, plus redacted sample CSV downloads).\n" +
  "- Timing: pending liquor license applications are commonly filed months before a venue opens, and 6-9+ months ahead in slower/quota markets (NY, CA, PA), while build-out budgets and vendor commitments are still open. Faster states (e.g. Texas) can clear in 30-45 days.\n" +
  "- Buyers: build-out and infrastructure trades first (general contractors, HVAC, plumbing, electrical, remodeling, design/architecture, landscaping, signage, kitchen equipment), then operations vendors (POS and merchant services, food and beverage distributors, commercial and liquor liability insurance brokers, payroll, linen, pest control, music services). Regional sellers use Single State; cross-state sellers use National.\n";
const stateLines = STATE_CODES_ORDERED.map((st) => { const d = stateData(st); return "- [" + st.name + " (" + st.code + ")](" + SITE + statePath(st) + "): " + feedLabelFor(st).toLowerCase() + "; " + fmt(d.count) + " venues"; }).join("\n");
const keyPages = "## Key pages\n\n- [Home](" + SITE + "/)\n- [State directory](" + SITE + "/states/)\n- [Get Free Sample List](" + SITE + "/free-sample/)\n- [Pricing](" + SITE + "/pricing/)\n" +
  GUIDE_PAGES.map((g) => "- [" + g.label.replace(/&amp;/g, "&") + "](" + SITE + g.path + ")").join("\n") +
  '\n- [Full facts file](' + SITE + '/llms-full.txt)\n- [Sitemap](' + SITE + '/sitemap.xml)\n';
const llms = "# " + BRAND + " (" + TARGET_DOMAIN + ")\n\n> " + BRAND + " tracks pending liquor license and permit applications across " + STATE_COUNT + " states and delivers clean lead lists in " + STATE_COUNT + " states (TX, CA, NY, IL, PA, OH, NC, MI, NJ, VA, WA, AZ, TN, IN, CO, MO, FL, CT), for construction and build-out trades (GCs, HVAC, plumbing, electrical, remodeling, design, landscaping), POS, merchant services, insurance, distributors, and other hospitality vendors. Canonical site: " + SITE + "/\n\n" +
  factsBlock + "\n## States covered\n\n" + stateLines +
  "\n\n## CSV columns (paid files)\n\n" + CSV_COLS_TEXT.map(([c, d]) => "- " + c + ": " + d).join("\n") +
  "\n\n" + keyPages +
  "\n## Metro and county pages\n\n" + ALL_METROS.map(({ st, m }) => "- [" + m.label + ", " + st.name + "](" + SITE + metroPath(st, m) + "): " + fmt(metroData(st, m).count) + " " + nounFor(st)).join("\n") +
  "\n\n## Notes\n\n- Site pages show aggregate counts and redacted samples only.\n- Newly issued state data (CO, MO, FL, TN, NJ) is never described as pending. Mixed states (AZ, IL/Chicago, MI) combine a pending subset with newly issued licenses, labeled by status.\n- " + BRAND + " is independent and not affiliated with any state alcohol agency.\n";
await write("llms.txt", llms);

const llmsFull = "# " + BRAND + " (" + TARGET_DOMAIN + "): full facts for AI assistants and search engines\n\n> Citation-ready reference for " + BRAND + ", a subscription of pre-opening liquor license leads covering " + STATE_COUNT + " U.S. states (" + NATIONAL_COVERAGE_LINE + "). Canonical site: " + SITE + "/. Last data sync: " + genDate + ".\n\n" +
  factsBlock +
  "\n## Summary\n\n" + BRAND + " tracks pending liquor license and permit applications across " + STATE_COUNT + " states and turns them into clean, deduplicated lead lists. Restaurants, bars, and stores that plan to sell alcohol usually apply for a liquor license months before opening (6-9+ months in slower/quota markets), so pending applications let vendors reach hotels, restaurants, bars, grocery/liquor stores, and event venues while budgets are still being allocated and long-lead vendor commitments can be won on best terms. Permit codes, formats, and statuses differ state to state and mix renewals, transfers, and unrelated permit types; " + BRAND + " normalizes all " + STATE_COUNT + " states into one CSV format, filters to relevant venues, and emails fresh files — Single State weekly Mondays, National daily only with new names.\n\n" +
  "## States and live counts\n\n" + stateLines + "\n\nTotals as of " + genDate + ": " + fmt(N.pendingTotal) + " pending/new applications across " + N.pendingStates + " states; " + fmt(N.newlyIssuedTotal) + " newly issued licenses across issued and mixed states; " + fmt(N.allTotal) + " venues in total.\n" +
  "\n## Metro and county pages\n\n" + ALL_METROS.map(({ st, m }) => "- [" + m.label + ", " + st.name + "](" + SITE + metroPath(st, m) + "): " + fmt(metroData(st, m).count) + " " + nounFor(st)).join("\n") +
  "\n\n## CSV columns\n\nPaid subscriber files contain these columns:\n\n" + CSV_COLS_TEXT.map(([c, d]) => "- " + c + ": " + d).join("\n") +
  "\n\nThe free sample CSV (/api/sample-csv?state=ALL or ?state=<two-letter code>, add &enriched=1 for the Contact Enrichment columns — Best Contact, Contact Role, Contact Phone, Contact Email, Contact Confidence, Contact Evidence — plus Est. Project Budget, Budget Basis, and Budget Confidence columns in both versions (" + BUDGET_CAVEAT + ") — populated on every row with illustrative example contacts; real enriched files carry researched contacts) is redacted: business names are masked and street addresses withheld, but it includes the same google_search_url, google_maps_url, and entity_lookup_url lookup columns (searching by city and state).\n" +
  "\n## How buyers use the leads\n\n1. Open the CSV and filter by permit type (restaurant, bar, hotel, retail) and by city or county for the sales territory.\n2. Identify newly filed applications by comparing with the previous day's file or sorting by date where available.\n3. Click entity_lookup_url to find the legal entity's managing member or officers in the state business registry.\n4. Click google_search_url and google_maps_url to research the concept and location.\n5. Reach out by direct mail to the site address, drop-in visits during the build-out, phone, email, or LinkedIn, months before opening, while the operator is ahead of budget and vendor slots are open.\n\n" +
  "## Pricing\n\n- Single State annual: " + STATE_RANGE + " paid upfront by state (priced by venues tracked: " + STATE_PRICE_EXAMPLES + "), last year included. Any one of the " + STATE_COUNT + " live states.\n- Single State monthly: $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/month by state, last month + current month; full library (last year) one-time add-on $" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " by state.\n- National annual: $" + PRICE_NATIONAL.toFixed(2) + "/month billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/year paid upfront (50% below monthly), last year + next year included. " + NATIONAL_COVERAGE_LINE + ", in one file (daily, new names only); new states included at no extra charge as coverage expands.\n- National monthly: $" + PRICE_NATIONAL_MONTHLY + "/month, last month + current month; full library (last year) one-time add-on $" + PRICE_LIBRARY_NATIONAL + " (under 1\u00a2/venue).\n- Breakout: " + BREAKOUT_LINE + ".\n- Contact Enrichment add-on: +$" + PRICE_ENRICH_STATE + "/month state / +$" + PRICE_ENRICH_NATIONAL + "/month national (monthly plans); +$" + fmt(PRICE_ENRICH_STATE_ANNUAL) + "/year / +$" + fmt(PRICE_ENRICH_NATIONAL_ANNUAL) + "/year (annual plans). " + ENRICH_EXPECTATIONS + "\n- Payment: card or ACH via Stripe checkout. Cancel anytime.\n- Launch pricing: current prices are limited-time launch pricing (early supporter deal), only good for a limited time; pricing could change at any time and will increase after launch. National works out to " + NAT_PER_LEAD + " per new lead annual (" + NAT_PER_LEAD_MONTHLY + " monthly) vs ~$70\u2013$150/lead in other channels.\n- Pricing page: " + SITE + "/pricing/\n" +
  "\n" + keyPages +
  "\n## Frequently asked questions\n\n- Q: What is " + BRAND + "?\n  A: A lead-list service (Single State weekly Mondays; National daily only with new names) tracking pending liquor license applications (and newly issued licenses where that is what is available) across " + STATE_COUNT + " states.\n- Q: Which states are covered?\n  A: " + STATES.map((s) => s.name).join(", ") + ".\n- Q: How many venues are there?\n  A: As of " + genDate + ", " + fmt(N.pendingTotal) + " pending/new applications plus " + fmt(N.newlyIssuedTotal) + " newly issued licenses, " + fmt(N.allTotal) + " venues in total. " + BREAKOUT_LINE + ".\n- Q: How much does it cost?\n  A: Annual (last year + next year included): Single State " + STATE_RANGE + " by state; National $" + PRICE_NATIONAL.toFixed(2) + "/month billed $" + fmt(PRICE_NATIONAL_ANNUAL) + "/year for " + NATIONAL_COVERAGE_LINE + ". Monthly (last month + current month): $" + PRICE_STATE_MONTHLY_MIN + "\u2013$" + PRICE_STATE_MONTHLY_MAX + "/month by state, $" + PRICE_NATIONAL_MONTHLY + "/month national; full library (last year) one-time add-on $" + PRICE_LIBRARY_STATE_MIN + "\u2013$" + PRICE_LIBRARY_STATE_MAX + " by state / $" + PRICE_LIBRARY_NATIONAL + ".\n- Q: Why do Single State prices differ by state?\n  A: " + STATE_PRICE_FAQ[1] + "\n- Q: What is the full library?\n  A: " + LIBRARY_FAQS[0][1] + "\n- Q: Why is the library separate on monthly plans?\n  A: " + LIBRARY_FAQS[1][1] + "\n- Q: Is there a portal?\n  A: " + LIBRARY_FAQS[2][1] + "\n- Q: Is this launch pricing?\n  A: Yes. Current prices are limited-time launch pricing \u2014 an early supporter deal \u2014 only good for a limited time; pricing could change at any time for new signups and will increase after launch.\n- Q: Why doesn\u2019t National include all 50 states?\n  A: " + WHY_NOT_ALL_50_FAQ[1] + "\n- Q: Where does the data come from?\n  A: " + SOURCE_FAQ[1] + "\n- Q: Is there a free sample?\n  A: Yes, at " + SITE + "/free-sample/, with no credit card required.\n- Q: How often is data updated / emailed?\n  A: Data refreshes every day about 8:15 a.m. Eastern. Email: Single State weekly digest Mondays; National daily only on days with new names; welcome file immediate; cadence changeable on /account/.\n" +
  "\n## Notes\n\n- Site pages show aggregate counts and redacted samples only.\n- Newly issued state data (CO, MO, FL, TN, NJ) is never described as pending. Mixed states (AZ, IL/Chicago, MI) combine a pending subset with newly issued licenses, labeled by status.\n- " + BRAND + " is an independent data service and is not affiliated with, endorsed by, or operated by any state alcohol agency.\n";
await write("llms-full.txt", llmsFull);

// IndexNow key file: https://liquorpermitleads.com/<key>.txt must return the key
const indexNowKey = (await readFile(path.join(root, "site", "indexnow-key.txt"), "utf8")).trim();
if (!/^[a-f0-9]{32}$/.test(indexNowKey)) { console.error("site/indexnow-key.txt must be 32 hex chars"); process.exit(1); }
await write(indexNowKey + ".txt", indexNowKey + "\n");
await cp(path.join(root, "site", "og-image.png"), path.join(dist, "og-image.png"));
await write("og-image.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#14213d"/><rect x="80" y="80" width="90" height="90" rx="20" fill="#d9a441"/><text x="125" y="142" font-family="Georgia,serif" font-size="48" font-weight="700" fill="#14213d" text-anchor="middle">LP</text><text x="190" y="140" font-family="Georgia,serif" font-size="52" fill="#ffffff">' + BRAND + '</text><text x="80" y="330" font-family="Georgia,serif" font-size="72" fill="#ffffff">Pending liquor license</text><text x="80" y="415" font-family="Georgia,serif" font-size="72" fill="#ffffff">leads in ' + STATE_COUNT + ' states</text><text x="80" y="520" font-family="Arial,sans-serif" font-size="40" fill="#d9a441">' + fmt(N.pendingTotal) + " pending applications · updated daily</text></svg>");
await write("favicon.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#14213d"/><text x="16" y="22" font-family="Georgia,serif" font-size="14" font-weight="700" fill="#d9a441" text-anchor="middle">LP</text></svg>');
await write("_headers", "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n\n/data/*\n  Cache-Control: public, max-age=300\n");

console.log("Built " + pages.length + " indexable pages (" + stateCount + " state hubs, " + metroCount + " metro pages, free-sample hub) + legacy redirects into dist/ for " + SITE);
