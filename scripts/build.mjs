#!/usr/bin/env node
// Builds the static Liquor Permit Leads site (liquorpermitleads.com) into dist/.
// Inputs: site/config.json, site/data/states-summary.json (redacted multi-state
// summary written by scripts/sync-states.mjs) and data/public-summary.json (legacy Texas).
// Only redacted public data is copied into dist/.
import { mkdir, readFile, writeFile, rm, cp } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const cfg = JSON.parse(await readFile(path.join(root, "site", "config.json"), "utf8"));
const SITE = (process.env.SITE_URL || cfg.siteUrl).replace(/\/$/, "");
const BRAND = cfg.brand || "Liquor Permit Leads";
const TARGET_DOMAIN = cfg.targetDomain || "liquorpermitleads.com";
const PRICE_STATE = cfg.priceStatewide || 99;
const PRICE_NATIONAL = cfg.priceNational || 199;
const summaryPath = path.join(root, "site", "data", "states-summary.json");
if (!existsSync(summaryPath)) {
  console.error("site/data/states-summary.json missing; run node scripts/sync-states.mjs first");
  process.exit(1);
}
const DATA = JSON.parse(await readFile(summaryPath, "utf8"));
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
const pages = [];

const stateData = (st) => DATA.states[st.code] || { count: 0, topAreas: [], permitTypes: [], samples: [], metros: {}, statuses: {}, freshestDate: "" };
const metroData = (st, m) => stateData(st).metros[m.slug] || { count: 0, permitTypes: [], samples: [], freshestDate: "" };
const isIssued = (st) => st.feedKind === "newly-issued";
const kindBadge = (st) => isIssued(st)
  ? '<span class="badge badge-issued">Newly issued licenses</span>'
  : '<span class="badge badge-pending">Pending applications</span>';
const nounFor = (st) => isIssued(st) ? "newly issued licenses" : (st.code === "WA" ? "new applications (last 30 days)" : "pending applications");
const statePath = (st) => "/states/" + st.slug + "/";
const metroPath = (st, m) => "/states/" + st.slug + "/" + m.slug + "/";
const ALL_METROS = STATES.flatMap((st) => st.metros.map((m) => ({ st, m })));

function checkout(plan, ref) {
  const base = plan === "national" ? cfg.stripeNationalLink : cfg.stripeStateLink || cfg.stripeStatewideLink;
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
  logo: SITE + "/og-image.svg",
  description: "Daily lead lists of pending liquor license and permit applications (and newly issued licenses where states publish those instead) from official state alcohol agencies in 10 states.",
};

function layout({ path: p, title, description, body, schemas = [], nav = p, noindex = false, scripts = [] }) {
  const url = SITE + p;
  if (!noindex) pages.push({ path: p, title, description });
  const navItems = [["/", "Home"], ["/states/", "States"], ["/free-sample/", "Get Free Sample List"], ["/pricing/", "Pricing"], ["/methodology/", "Methodology"]];
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
"<title>" + esc(title) + "</title>\n" +
'<meta name="description" content="' + esc(description) + '">\n' +
'<link rel="canonical" href="' + url + '">\n' +
'<meta name="robots" content="' + (noindex ? "noindex,follow" : "index,follow,max-snippet:-1,max-image-preview:large") + '">\n' +
'<meta property="og:type" content="website">\n<meta property="og:site_name" content="' + esc(BRAND) + '">\n' +
'<meta property="og:title" content="' + esc(title) + '">\n<meta property="og:description" content="' + esc(description) + '">\n' +
'<meta property="og:url" content="' + url + '">\n<meta property="og:image" content="' + SITE + '/og-image.svg">\n<meta property="og:locale" content="en_US">\n' +
'<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:title" content="' + esc(title) + '">\n<meta name="twitter:description" content="' + esc(description) + '">\n' +
'<meta name="theme-color" content="#14213d">\n<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n<link rel="stylesheet" href="/styles.css">\n<link rel="alternate" type="text/plain" title="LLMs" href="/llms.txt">\n' +
schemas.map(jsonLd).join("\n") + '\n</head>\n<body>\n<a class="skip" href="#main">Skip to content</a>\n' +
'<header class="site"><div class="wrap nav">\n<a class="brand" href="/"><span class="mark">LP</span><span>' + esc(BRAND) + "<small>Pre-opening liquor license leads · 10 states</small></span></a>\n" +
'<nav class="main" aria-label="Main">\n' + navItems.map(([h, t]) => '<a href="' + h + '"' + (nav === h ? ' aria-current="page"' : "") + ">" + t + "</a>").join("\n") +
'\n<a class="btn btn-primary" href="/pricing/">Subscribe</a>\n</nav>\n</div></header>\n<main id="main">\n' + body + "\n</main>\n" +
'<footer class="site"><div class="wrap">\n<div class="foot-grid">\n' +
"<div><h4>" + esc(BRAND) + "</h4><p>Daily lists of pending liquor license and permit applications for hospitality vendors: POS, distributors, insurance, commercial kitchen equipment, merchant services, signage, and more.</p></div>\n" +
'<div><h4>States</h4><ul>\n' + STATES.map((st) => '<li><a href="' + statePath(st) + '">' + st.name + (isIssued(st) ? " (newly issued)" : "") + "</a></li>").join("\n") +
'\n<li><a href="/states/">All states</a></li></ul></div>\n' +
'<div><h4>Product</h4><ul><li><a href="/pricing/">Pricing</a></li><li><a href="/free-sample/">Get Free Sample List</a></li><li><a href="/methodology/">Data &amp; methodology</a></li><li><a href="/llms.txt">llms.txt</a></li></ul></div>\n' +
'<div><h4>Texas metros</h4><ul>\n' + STATES[0].metros.map((m) => '<li><a href="' + metroPath(STATES[0], m) + '">' + esc(m.name) + " pending applications</a></li>").join("\n") +
'\n<li><a href="/texas-statewide/">Texas statewide</a></li></ul></div>\n' +
"</div>\n<p class=\"legal\">" + esc(BRAND) + " is an independent data service and is not affiliated with, endorsed by, or operated by any state alcohol agency, including the Texas Alcoholic Beverage Commission (TABC), California ABC, New York State Liquor Authority, Virginia ABC, Pennsylvania LCB, Connecticut DCP, Indiana ATC, Washington LCB, Colorado Liquor Enforcement Division, or Missouri ATC. Data is republished from official public records and may contain errors or change as applications are reviewed. Colorado and Missouri publish newly issued licenses rather than pending applications; those are always labeled newly issued. Use lead data in compliance with applicable marketing, privacy, and anti-spam laws. &copy; " + new Date().getFullYear() + " " + esc(BRAND) + ".</p>\n</div></footer>\n" +
'<script src="/lead-form.js" defer><\/script>\n' + scripts.map((s) => '<script src="' + s + '" defer><\/script>').join("\n") + "\n</body>\n</html>\n";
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
    creator: { "@id": SITE + "/#org" }, dateModified: DATA.generatedAt,
    spatialCoverage: { "@type": "AdministrativeArea", name: area },
    keywords: st ? [st.name + " liquor license", st.acronym + " " + (isIssued(st) ? "newly issued licenses" : "pending applications"), "pre-opening restaurant leads", "bar leads", "hospitality sales leads"]
      : ["liquor license leads", "pending liquor license applications", "pre-opening restaurant leads", "bar leads", "hospitality sales leads"],
    variableMeasured: ["Business name", "Permit type", "City", "County", "Application status", "Filing date (where published)"],
    size: fmt(count) + " " + (st ? nounFor(st) : "records"), isAccessibleForFree: false,
  };
}
function productSchema(p) {
  const offer = (name, price) => ({
    "@type": "Offer", name, price: price.toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock", url: SITE + "/pricing/",
    priceSpecification: { "@type": "UnitPriceSpecification", price: price.toFixed(2), priceCurrency: "USD", billingDuration: "P1M", unitText: "month" },
  });
  return {
    "@context": "https://schema.org", "@type": "Product",
    name: BRAND + " – Liquor License Application Leads",
    description: "Monthly CSV subscription listing pending liquor license applications (and newly issued licenses for Colorado and Missouri) with business name, street address, city, county, permit type, status, and date where published. Delivered by email daily.",
    brand: { "@type": "Brand", name: BRAND }, url: SITE + p, image: SITE + "/og-image.svg", category: "B2B sales leads / business data",
    offers: [offer("Single State – monthly", PRICE_STATE), offer("National – monthly", PRICE_NATIONAL)],
  };
}

function sampleTable(rows, st, caption) {
  const areaLabel = st ? st.areaLabel : "County";
  const dated = rows.some((r) => r.date);
  const head = "<tr>" + (dated ? "<th>Date</th>" : "") + "<th>Business (masked)</th><th>Permit type</th><th>City</th><th>" + esc(areaLabel) + "</th><th>Status</th><th>Street address</th></tr>";
  const body = rows.length ? rows.map((r) => "<tr>" + (dated ? "<td>" + esc(r.date || "–") + "</td>" : "") + "<td>" + esc(r.name) + "</td><td><span class=\"tag\">" + esc(r.permitType) + "</span></td><td>" + esc(r.city || "–") + "</td><td>" + esc(r.area || "–") + "</td><td>" + esc(r.status || "–") + '</td><td class="locked">Subscribers only</td></tr>').join("\n")
    : '<tr><td colspan="7" class="muted">No sample rows available for this area in the latest refresh.</td></tr>';
  return '<div class="table-wrap"><table class="samples">' + (caption ? "<caption>" + esc(caption) + "</caption>" : "") + "<thead>" + head + "</thead><tbody>" + body + "</tbody></table></div>\n" +
    '<p class="muted small">Public samples show up to 5 rows with business names partially masked. Subscribers receive every row with full business name, street address, ZIP, and available contact details, plus one-click Google Search, Google Maps, and State LLC / Entity Lookup links.</p>';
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
  return '<div class="table-wrap"><table class="decoder"><thead><tr><th>Code / type</th><th>Official name</th><th>What it usually means for vendors</th></tr></thead><tbody>' +
    st.decoder.map(([c, n, m]) => "<tr><td><span class=\"tag\">" + esc(c) + "</span></td><td>" + esc(n) + "</td><td>" + esc(m) + "</td></tr>").join("\n") +
    '</tbody></table></div>\n<p class="muted small">Source: official ' + esc(st.agency) + " license types, compiled by " + esc(BRAND) + ". Descriptions are plain-English summaries.</p>";
}

const LOOKUP_COPY = "Each row also includes three one-click lookup links: a Google Search link for the business name and city, a Google Maps link for the business and street address, and a State LLC / Entity Lookup link for the legal entity's state business registry, to help find the owner.";
function csvColumnsSection() {
  const cols = [["State", "Two-letter state code"], ["Record ID", "Agency record or license number"], ["Business / Legal Name", "Business, legal entity, or trade name as published"], ["DBA / Trade Name", "Trade name where the agency lists one separately"], ["Street Address", "Premises street address"], ["City", "Premises city"], ["County / Area", "County or local area"], ["ZIP", "ZIP code where published"], ["Permit Type Code", "Agency permit or license type code"], ["Permit Type", "Plain-English permit type"], ["Status", "Application or license status"], ["Feed Type", "Pending application, new application, or newly issued license"], ["Date", "Filing, status, or issue date where published"], ["Phone", "Phone number where the agency publishes one"], ["google_search_url", "One-click Google Search for the business name, city, and state"], ["google_maps_url", "One-click Google Maps search for the business and street address"], ["entity_lookup_url", "One-click State LLC / Entity Lookup for the legal entity in that state's business registry"]];
  return '<section class="alt" id="csv-columns"><div class="wrap"><h2>What\'s in each CSV</h2><p>' + LOOKUP_COPY + ' Paid daily files include every column below. The free sample CSV uses the same lookup columns with business names masked and street addresses withheld.</p><div class="table-wrap"><table><thead><tr><th>Column</th><th>What it contains</th></tr></thead><tbody>' +
    cols.map(([c, d]) => "<tr><td><code>" + esc(c) + "</code></td><td>" + esc(d) + "</td></tr>").join("") +
    "</tbody></table></div></div></section>\n";
}

const VENDORS = [["pos", "POS systems"], ["insurance", "Commercial insurance"], ["distributor", "Beverage distributor"], ["kitchen", "Kitchen / hood equipment"], ["merchant", "Merchant services"], ["other", "Other"]];

function leadForm({ st, m, id = "lead-form", heading, sub }) {
  const place = m ? m.name : st ? st.name : "";
  const agency = st ? st.acronym : "";
  const h = heading || (m ? "Sample Local List" + (place ? ": " + place : "") : "Get Free Sample List");
  const s = sub || ("Free, no credit card. We'll email a clean, deduplicated sample list of upcoming " + (place ? place + " " : "local ") + "openings" + (st && isIssued(st) ? " (newly licensed venues)" : "") + ", with plain-English license types included.");
  const stateSel = '<label>State<select name="state" required><option value="">Choose a state…</option>' +
    STATES.map((x) => '<option value="' + x.code + '"' + (st && st.code === x.code ? " selected" : "") + ">" + esc(x.name) + (isIssued(x) ? " (newly issued)" : "") + "</option>").join("") +
    '<option value="ALL">All 10 states</option></select></label>';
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
const STATE_LIST = ["CA", "NY", "VA", "TX", "PA", "CT", "IN", "WA", "CO", "MO"].filter((c) => LIVE_STATE_CODES.includes(c)).join(", ");
const NATIONAL_NOTE = "*Includes 10 live states today (" + STATE_LIST + ") with more states on the way.";

// Two plans only: Single State ($99/mo, any 1 of the 10 live states) and National ($199/mo, all 10).
// ref: optional state code passed to Stripe as client_reference_id (fallback if the state dropdown is missing).
function pricingCards(ref) {
  const stateHref = checkout("state", ref);
  const natHref = checkout("national");
  const st = ref ? STATES.find((x) => x.code === ref) : null;
  return '<div class="price-grid">\n' +
    '<div class="price featured"><div class="plan-tag">Most popular</div><h3>Single State</h3><div class="amt">$' + PRICE_STATE + '<small>/mo</small></div><p>Every covered record for any <strong>one</strong> of the 10 live states (' + STATE_LIST + '). Pick your state at checkout' + (st ? "; choose " + esc(st.name) + " (" + st.code + ")" : "") + '.</p><ul><li>Full business names &amp; street addresses statewide</li><li>Every metro and county in the state</li><li>Daily email delivery as CSV</li><li>One-click Google Search, Google Maps &amp; State LLC / Entity Lookup links</li><li>Permit-type decoding</li><li>Cancel anytime</li></ul><a class="btn btn-primary" href="' + stateHref + '"' + checkoutAttrs(stateHref) + ">Start Single State – $" + PRICE_STATE + '/mo</a><p class="muted small">Secure Stripe checkout · choose your state · card or ACH</p></div>\n' +
    '<div class="price national"><h3>National<sup class="ast">*</sup></h3><div class="amt">$' + PRICE_NATIONAL + '<small>/mo</small></div><p>Every covered record across all 10 live states in one daily file, for vendors selling nationally.</p><ul><li>10 states, one daily file</li><li>State &amp; metro columns for easy filtering</li><li>New states added as coverage expands</li><li>Daily email delivery as CSV</li><li>Cancel anytime</li></ul><a class="btn btn-primary" href="' + natHref + '"' + checkoutAttrs(natHref) + ">Start National – $" + PRICE_NATIONAL + '/mo</a><p class="muted small nat-note"><sup>*</sup>' + NATIONAL_NOTE.slice(1) + '</p><p class="muted small">Secure Stripe checkout · card or ACH</p></div>\n' +
    "</div>";
}

function stateCards(filter = true) {
  const cards = STATES.map((st) => {
    const d = stateData(st);
    return '<a class="metro state-card" data-kind="' + st.feedKind + '" data-name="' + esc((st.name + " " + st.acronym).toLowerCase()) + '" href="' + statePath(st) + '"><div class="badges">' + kindBadge(st) + (d.refreshStatus === "stale" ? '<span class="badge">Last good refresh</span>' : "") + '</div><div class="n">' + fmt(d.count) + '</div><div class="t">' + esc(st.name) + " · " + esc(st.acronym) + '</div><div class="s">' + esc(nounFor(st)) + " · " + st.metros.length + " metro pages</div></a>";
  }).join("\n");
  const controls = filter ? '<div class="filters" id="state-filter"><label>Filter states<input type="search" id="state-q" placeholder="e.g. California or SLA"></label><div class="seg" role="group" aria-label="Feed type"><button type="button" data-kind="all" aria-pressed="true">All 10</button><button type="button" data-kind="pending" aria-pressed="false">Pending (8)</button><button type="button" data-kind="newly-issued" aria-pressed="false">Newly issued (2)</button></div></div>' : "";
  return controls + '<div class="metro-grid" id="state-cards">\n' + cards + "\n</div>";
}

function metroCards(st) {
  return '<div class="metro-grid">\n' + st.metros.map((m) => { const d = metroData(st, m); return '<a class="metro" href="' + metroPath(st, m) + '"><div class="n">' + fmt(d.count) + '</div><div class="t">' + esc(m.label) + '</div><div class="s">' + esc(nounFor(st)) + "</div></a>"; }).join("\n") + "\n</div>";
}

const freshness = (st, d) => d.freshestDate ? "newest record dated " + fmtDate(d.freshestDate) : "synced " + genDate;

// ---------------- Home ----------------
function homePage() {
  const faqs = [
    ["What is " + BRAND + "?", BRAND + " tracks pending liquor license and permit applications published by official state alcohol agencies and turns them into clean daily lead lists for hospitality vendors. Coverage today: Texas, California, New York, Virginia, Pennsylvania, Connecticut, Indiana, and Washington pending applications, plus newly issued licenses for Colorado and Missouri."],
    ["Why are Colorado and Missouri labeled newly issued?", "Colorado and Missouri do not publish pending new-application lists. Their official feeds list recently approved or newly issued licenses, so we label them newly issued everywhere and never present them as pending applications."],
    ["Why pay for cleaned daily feeds instead of using the raw state portals?", "Raw state portals mix permit codes, add-on certificates, renewals, transfers, tobacco, and event permits, use different formats (Socrata JSON, ZIP/CSV, XLSX, HTML reports), and have no daily 'what's new' view or email delivery. We normalize all 10 states into one format, filter to the relevant records, deduplicate, and deliver a fresh CSV every morning."],
    ["Who buys liquor permit leads?", "POS and payments reps, beverage distributors, commercial insurance brokers, hood and kitchen equipment dealers, signage companies, merchant services providers, and other vendors who want to reach bars, restaurants, and stores before or just after they open."],
    ["How much does it cost?", "There are two plans. Single State is $" + PRICE_STATE + "/month and covers any one of the 10 live states (CA, NY, VA, TX, PA, CT, IN, WA, CO, MO); you choose your state at checkout. National is $" + PRICE_NATIONAL + "/month and covers all 10 live states, with more states on the way."],
    ["Can I see a sample first?", 'Yes. Use <a href="/free-sample/">Get Free Sample List</a> to receive a clean, deduplicated sample list of upcoming local openings for any state or metro, with plain-English license types included.'],
    ["How often is the data updated?", "The site and subscriber files refresh every day at about 8:15 a.m. Eastern. If one state agency's server is temporarily unavailable, that state's last-known-good counts stay published until it recovers."],
  ];
  const body = '<section class="hero"><div class="wrap hero-grid">\n<div>\n<div class="eyebrow"><span class="dot"></span> Live official state data · synced ' + esc(genDate) + "</div>\n" +
    "<h1>Find bars, restaurants, and stores before they open — across 10 states.</h1>\n" +
    '<p class="lead">' + esc(BRAND) + " turns official pending liquor license applications from Texas, California, New York, Virginia, Pennsylvania, Connecticut, Indiana, and Washington into clean, daily lead files, and adds newly issued licenses from Colorado and Missouri. Reach new venues while they are still choosing POS systems, distributors, insurance, and equipment.</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="/free-sample/">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">See plans from $' + PRICE_STATE + '/mo</a></div>\n</div>\n' +
    '<aside class="stat-card" aria-label="Live national counts"><div class="big">' + fmt(N.pendingTotal) + '</div><div class="lbl">pending liquor license applications across ' + N.pendingStates + ' states</div>\n<div class="mini-stats">\n' +
    "<div><b>" + fmt(N.newlyIssuedTotal) + "</b><span>newly issued licenses (CO &amp; MO)</span></div>\n<div><b>" + N.statesCovered + "</b><span>states covered</span></div>\n" +
    "<div><b>" + ALL_METROS.length + "</b><span>metro &amp; county pages</span></div>\n<div><b>" + fmt(N.allTotal) + "</b><span>total records tracked</span></div>\n</div>\n" +
    '<p class="src">Sources: official state alcohol agency open data and public exports. Synced ' + esc(genDate) + ".</p></aside>\n</div></section>\n\n" +
    '<section class="alt" id="states"><div class="wrap"><div class="section-head"><h2>Live counts by state</h2><p class="muted">Pending application states are labeled separately from newly issued license states. Pick a state to see top counties and metros, the agency permit-type decoder, and redacted samples.</p></div>\n' +
    stateCards(true) + '\n<p class="muted"><a href="/states/">Browse the full state directory →</a></p></div></section>\n\n' +
    '<section><div class="wrap"><div class="section-head"><h2>Why vendors pay for cleaned daily feeds</h2></div><div class="grid-3">\n' +
    '<div class="card"><h3>One clean format</h3><p>Ten agencies publish in different formats with cryptic permit codes. We normalize names, permit types, cities, and counties into one consistent CSV.</p></div>\n' +
    '<div class="card"><h3>Filtered to real openings</h3><p>Renewals, cannabis, tobacco, special-event, and auction records are filtered out where the source mixes them in, and add-on certificates are flagged.</p></div>\n' +
    '<div class="card"><h3>Daily delivery, early timing</h3><p>A fresh file lands every morning, so you reach applicants while they are still buildinhttps://placeholder.invalid</p></div>\n'.replace("buildinhttps://placeholder.invalid", "building out, buying equipment, and signing vendor contracts.") +
    '</div></div></section>\n\n<section class="alt" id="pricing"><div class="wrap"><div class="section-head"><h2>Simple monthly pricing</h2><p class="muted">Cover one state, or go national. Two simple plans, checkout in under a minute.</p></div>\n' + pricingCards() + '</div></section>\n\n' +
    '<section><div class="wrap">' + leadForm({ id: "home-sample", heading: "Get Free Sample List", sub: "Pick your state, metro, and business type. We'll email a clean, deduplicated sample list of upcoming local openings, with plain-English license types included." }) + "</div></section>\n\n" +
    '<section class="alt"><div class="wrap"><div class="section-head"><h2>Frequently asked questions</h2></div>\n' + faqHtml(faqs) + "</div></section>";
  return layout({
    path: "/", title: BRAND + " – Pending Liquor License Leads in 10 States, Updated Daily",
    description: "Daily pending liquor license application leads for TX, CA, NY, VA, PA, CT, IN & WA, plus newly issued CO & MO licenses. " + fmt(N.pendingTotal) + " pending applications tracked. Get a free sample list.",
    body, schemas: [{ "@context": "https://schema.org", ...org }, datasetSchema(BRAND + " national liquor permit leads", "Daily counts of pending liquor license applications and newly issued licenses from official state agencies in 10 states.", "/", N.allTotal, "United States"), faqSchema(faqs), productSchema("/")],
    scripts: ["/states.js"],
  });
}

// ---------------- States directory ----------------
function statesIndexPage() {
  const faqs = [
    ["Which states does " + BRAND + " cover?", STATES.map((s) => s.name).join(", ") + ". Colorado and Missouri are newly issued license feeds."],
    ["How do I get leads for one metro?", "Open a state page and choose a metro, or use Get Free Sample List to request a free local sample list."],
  ];
  const rows = STATES.map((st) => { const d = stateData(st); return "<tr><td><a href=\"" + statePath(st) + "\">" + esc(st.name) + "</a></td><td>" + esc(st.agency) + "</td><td>" + kindBadge(st) + "</td><td>" + fmt(d.count) + "</td><td>" + st.metros.map((m) => '<a href="' + metroPath(st, m) + '">' + esc(m.name) + "</a>").join(", ") + "</td></tr>"; }).join("\n");
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"]]) + "<h1>Liquor license leads by state</h1><p class=\"lead\">Live counts from " + N.statesCovered + " official state alcohol agencies: " + fmt(N.pendingTotal) + " pending applications in 8 states and " + fmt(N.newlyIssuedTotal) + " newly issued licenses in Colorado and Missouri. Synced " + esc(genDate) + ".</p></div></section>\n" +
    '<section><div class="wrap">' + stateCards(true) + '</div></section>\n<section class="alt"><div class="wrap"><h2>State directory</h2><div class="table-wrap"><table><thead><tr><th>State</th><th>Agency</th><th>Feed type</th><th>Records</th><th>Metro pages</th></tr></thead><tbody>' + rows + "</tbody></table></div></div></section>\n" +
    '<section><div class="wrap">' + leadForm({ id: "states-sample" }) + "</div></section>\n<section class=\"alt\"><div class=\"wrap\"><h2>FAQ</h2>" + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/states/", title: "Liquor License Leads by State – 10 State Directory | " + BRAND, description: "Directory of pending liquor license application leads by state: Texas, California, New York, Virginia, Pennsylvania, Connecticut, Indiana, Washington, plus newly issued Colorado and Missouri.", body,
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"]]), datasetSchema(BRAND + " state directory", "State-by-state counts of pending liquor license applications and newly issued licenses.", "/states/", N.allTotal, "United States"), faqSchema(faqs), productSchema("/states/")], scripts: ["/states.js"] });
}

// ---------------- State hub ----------------
function stateFaqs(st, d) {
  const issued = isIssued(st);
  return [
    ["Where does the " + st.name + " data come from?", "From the official " + st.agency + " (" + st.acronym + ") public data: " + st.sourceName + ". " + st.cadence + "."],
    [issued ? "Are these " + st.name + " licenses pending applications?" : "How many " + st.name + " liquor license applications are pending right now?",
      issued ? "No. " + st.name + " publishes " + st.feedLabel + ", not pending applications. The latest refresh lists " + fmt(d.count) + " " + nounFor(st) + ". We always label them newly issued."
        : "The latest refresh lists " + fmt(d.count) + " " + st.feedLabel + " (" + freshness(st, d) + "). Counts change daily as applications are filed and approved."],
    ["What do the " + st.acronym + " permit types mean?", "See the " + st.acronym + " permit-type decoder on this page. For example: " + st.decoder.slice(0, 3).map(([c, n]) => c + " = " + n).join("; ") + "."],
    ["What is included in the paid " + st.name + " lead file?", "Every record for your coverage area with full business name, street address, city, " + st.areaLabel.toLowerCase() + ", permit type, status, and date where the agency publishes one, delivered by email daily as CSV, with one-click Google Search, Google Maps, and State LLC / Entity Lookup links on every row."],
    ["Can I get a free " + st.name + " sample list?", "Yes. Use the Get Free Sample List form on this page to receive a clean, deduplicated sample list of upcoming " + st.name + " openings by email, with plain-English license types included."],
  ];
}

function statePage(st) {
  const d = stateData(st);
  const issued = isIssued(st);
  const faqs = stateFaqs(st, d);
  const title = issued ? st.query + " – Newly Issued | " + BRAND : st.query + " | " + BRAND;
  const desc = st.name + " " + st.acronym + " " + nounFor(st) + ": " + fmt(d.count) + " live records, top " + st.areaLabel.toLowerCase() + " counts, permit-type decoder, redacted samples, and a free sample list. " + (issued ? "Labeled newly issued, not pending." : "Updated daily.");
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(st.acronym) + " · " + esc(freshness(st, d)) + " " + kindBadge(st) + "</div>\n" +
    "<h1>" + esc(issued ? st.name + " Newly Issued Liquor Licenses" : st.query.replace(" Leads", " Leads")) + "</h1>\n" +
    '<p class="lead">' + (issued ? "Recently approved " : "Pending ") + esc(st.name) + " liquor licenses from the " + esc(st.agency) + ", cleaned and updated for hospitality vendors. <strong>" + fmt(d.count) + "</strong> " + esc(nounFor(st)) + " in the latest refresh." + (issued ? " <strong>These are newly issued licenses, not pending applications.</strong>" : "") + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="#state-sample">Get Free Sample List</a><a class="btn btn-outline" href="/pricing/">Subscribe: ' + esc(st.name) + " $" + PRICE_STATE + "/mo</a></div>\n" +
    '<div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(nounFor(st)) + '</span></div><div class="kpi"><b>' + fmt(d.areaCount) + "</b><span>" + esc(st.areaLabel.toLowerCase()) + 's represented</span></div><div class="kpi"><b>' + (d.permitTypes || []).length + (d.permitTypes && d.permitTypes.length >= 15 ? "+" : "") + '</b><span>permit types in feed</span></div><div class="kpi"><b>' + st.metros.length + "</b><span>metro pages</span></div></div>\n" +
    (d.refreshStatus === "stale" ? '<div class="callout">The ' + esc(st.acronym) + " source could not be refreshed today; showing the last-known-good counts.</div>" : "") +
    (st.code === "WA" && d.sourceMeta && d.sourceMeta.errorBanner ? '<div class="callout">The WSLCB report currently displays a notice that it contains errors due to a known data transfer issue.</div>' : "") +
    "</div></section>\n\n" +
    '<section><div class="wrap grid-2"><div><h2>Top ' + esc(st.areaLabel.toLowerCase()) + "s by " + esc(nounFor(st)) + "</h2>" + areaTable(st, d) + '</div><div><h2>Permit-type breakdown</h2>' + typeBars(d.permitTypes, 8) + "</div></div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.name) + ' metro pages</h2>' + metroCards(st) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>' + esc(st.acronym) + " permit-type decoder</h2>" + decoderTable(st) + "</div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>Redacted live sample: ' + esc(st.name) + "</h2>" + sampleTable(d.samples || [], st) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>About this ' + esc(st.name) + ' feed</h2><div class="prose"><p>' + esc(st.quirks) + '</p><p>Compiled from official ' + esc(st.acronym) + " filings published by the " + esc(st.agency) + ".</p></div></div></section>\n\n" +
    '<section class="alt"><div class="wrap">' + leadForm({ st, id: "state-sample" }) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>' + esc(st.name) + " FAQ</h2>" + faqHtml(faqs) + '</div></section>\n' +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.name) + " pricing</h2>" + pricingCards(st.code) + '<p class="muted">Explore other states: ' + STATES.filter((x) => x.code !== st.code).map((x) => '<a href="' + statePath(x) + '">' + esc(x.name) + "</a>").join(" · ") + ' · <a href="/free-sample/">Get Free Sample List</a></p></div></section>';
  return layout({ path: statePath(st), title, description: desc, body, nav: "/states/",
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)]]), datasetSchema(st.query, st.name + " " + nounFor(st) + " from the " + st.agency + ".", statePath(st), d.count, st.name, st), faqSchema(faqs), productSchema(statePath(st))] });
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
  const d = metroData(st, m);
  const sd = stateData(st);
  const issued = isIssued(st);
  const word = issued ? "newly issued liquor licenses" : st.code === "WA" ? "new liquor license applications" : "pending liquor license applications";
  const faqs = [
    ["How many " + word + " are there in " + m.label + "?", "The latest refresh lists " + fmt(d.count) + " " + word + " in " + m.label + ", out of " + fmt(sd.count) + " " + nounFor(st) + " statewide in " + st.name + "."],
    ["Where does this " + m.name + " data come from?", "From the official " + st.agency + " (" + st.acronym + "): " + st.sourceName + ". " + st.quirks],
    ["What does a " + m.name + " lead include?", "Subscribers get business name, street address, city, " + st.areaLabel.toLowerCase() + ", permit type, status, and date where published, delivered daily by email."],
    ["Can I get a free " + m.name + " sample list?", "Yes. Use the Sample Local List form on this page to receive a clean, deduplicated sample list of upcoming " + m.name + " openings by email, with plain-English license types included."],
  ];
  const others = st.metros.filter((x) => x.slug !== m.slug);
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]) +
    '<div class="eyebrow"><span class="dot"></span> ' + esc(st.acronym) + " · " + esc(freshness(st, d.count ? d : sd)) + " " + kindBadge(st) + "</div>\n" +
    "<h1>" + esc(m.name) + " " + (issued ? "Newly Issued Liquor Licenses" : "Pending Liquor License Leads") + "</h1>\n" +
    '<p class="lead"><strong>' + fmt(d.count) + "</strong> " + esc(word) + " in " + esc(m.label) + ", from the " + esc(st.agency) + ". Reach new " + esc(m.name) + " venues while they are still choosing vendors." + (issued ? " <strong>Newly issued licenses, not pending applications.</strong>" : "") + "</p>\n" +
    '<div class="cta-row"><a class="btn btn-primary" href="#metro-sample">Sample Local List: ' + esc(m.name) + '</a><a class="btn btn-outline" href="' + checkout("state", st.code) + '"' + checkoutAttrs(checkout("state")) + ">Get all " + esc(st.name) + " leads: $" + PRICE_STATE + "/mo</a></div>\n" +
    '<div class="kpis"><div class="kpi"><b>' + fmt(d.count) + "</b><span>" + esc(m.label) + '</span></div><div class="kpi"><b>' + fmt(sd.count) + "</b><span>" + esc(st.name) + " statewide</span></div><div class=\"kpi\"><b>" + (sd.count ? Math.round((d.count / sd.count) * 100) : 0) + '%</b><span>share of state</span></div><div class="kpi"><b>' + (d.permitTypes || []).length + "</b><span>permit types locally</span></div></div></div></section>\n\n" +
    '<section><div class="wrap grid-2"><div><h2>' + esc(m.name) + ' permit-type breakdown</h2>' + typeBars(d.permitTypes, 8) + '</div><div><h2>Why local vendors use ' + esc(m.name) + ' leads</h2><ul class="roi">' + VENDOR_ROI.map(([v, t]) => "<li><strong>" + v + ":</strong> " + t + "</li>").join("") + "</ul></div></div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>Redacted live sample: ' + esc(m.label) + "</h2>" + sampleTable(d.samples || [], st) + "</div></section>\n\n" +
    '<section><div class="wrap">' + leadForm({ st, m, id: "metro-sample" }) + "</div></section>\n\n" +
    '<section class="alt"><div class="wrap"><h2>' + esc(st.acronym) + " permit-type decoder</h2>" + decoderTable(st) + "</div></section>\n\n" +
    '<section><div class="wrap"><h2>' + esc(m.name) + " FAQ</h2>" + faqHtml(faqs) + '<p class="muted">More in ' + esc(st.name) + ': <a href="' + statePath(st) + '">' + esc(st.name) + " " + esc(nounFor(st)) + "</a>" + (others.length ? " · " + others.map((x) => '<a href="' + metroPath(st, x) + '">' + esc(x.name) + "</a>").join(" · ") : "") + ' · <a href="/free-sample/">Get Free Sample List</a> · <a href="/pricing/">Pricing</a></p></div></section>';
  return layout({ path: metroPath(st, m), title: m.name + " " + (issued ? "Newly Issued Liquor Licenses" : "Pending Liquor License Leads") + " (" + st.acronym + ") | " + BRAND,
    description: fmt(d.count) + " " + word + " in " + m.label + ". " + st.acronym + " data, local permit-type breakdown, redacted samples, and a free Sample Local List of upcoming " + m.name + " openings.",
    body, nav: "/states/",
    schemas: [breadcrumb([["Home", "/"], ["States", "/states/"], [st.name, statePath(st)], [m.name, metroPath(st, m)]]), datasetSchema(m.name + " " + word, word + " in " + m.label + " from the " + st.agency + ".", metroPath(st, m), d.count, m.label + ", " + st.name, st), faqSchema(faqs), productSchema(metroPath(st, m))] });
}

// ---------------- Free sample hub ----------------
function freeSamplePage() {
  const faqs = [
    ["What is in the free sample list?", "A clean, deduplicated sample list of upcoming openings for your chosen state or metro, with plain-English license types included."],
    ["Does the free sample list include street addresses?", "No. Free sample lists are redacted previews. Paid daily files include full business names, street addresses, ZIPs, and available contact details."],
    ["Is it really free?", "Yes, and no credit card is required."],
  ];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Get Free Sample List", "/free-sample/"]]) + '<h1>Get Free Sample List</h1><p class="lead">Pick your state, metro, and vendor category to get a clean, deduplicated Sample Local List of upcoming local openings, with plain-English license types included. <span id="plan-note" class="muted"></span></p></div></section>\n' +
    '<section><div class="wrap">' + leadForm({ id: "sample-hub", heading: "Sample Local List", sub: "Choose your state, metro, and vendor category. We email your sample list right away." }) + "</div></section>\n" +
    '<section class="alt"><div class="wrap"><h2>Download a free sample CSV</h2><p>Download a redacted sample CSV with the same one-click lookup columns as the paid daily files: <code>google_search_url</code>, <code>google_maps_url</code>, and <code>entity_lookup_url</code>. Sample rows have masked business names and no street addresses, so their lookup links search by city and state; subscriber files link to the exact business, address, and legal entity.</p><p class="cta-row"><a class="btn btn-primary" href="/api/sample-csv?state=ALL" download>Download all-states sample CSV</a>' + STATES.map((x) => '<a class="btn btn-outline" href="/api/sample-csv?state=' + x.code + '" download>' + esc(x.code) + ' sample CSV</a>').join("") + '</p></div></section>\n<section class="alt"><div class="wrap"><h2>Sample Local List by state</h2>' + stateCards(false) + '</div></section>\n<section><div class="wrap"><h2>FAQ</h2>' + faqHtml(faqs) + "</div></section>\n" + csvColumnsSection();
  return layout({ path: "/free-sample/", title: "Get Free Sample List – Liquor License Leads by State & Metro | " + BRAND, description: "Get a free sample list of upcoming local openings from pending liquor license applications for any covered state or metro: clean, deduplicated, with plain-English license types.", body,
    schemas: [breadcrumb([["Home", "/"], ["Get Free Sample List", "/free-sample/"]]), faqSchema(faqs), productSchema("/free-sample/"), datasetSchema(BRAND + " free samples", "Free redacted samples of pending liquor license applications by state and metro.", "/free-sample/", N.allTotal, "United States")] });
}

// ---------------- Pricing ----------------
function pricingPage() {
  const faqs = [
    ["Which payment methods are accepted?", "Card and ACH bank debit through Stripe checkout."],
    ["Which states can I choose for Single State?", "Single State ($" + PRICE_STATE + "/mo) covers any one of the 10 live states: CA, NY, VA, TX, PA, CT, IN, WA, CO, MO. Choose your state from the dropdown at Stripe checkout. Each Single State subscription covers one state; pick National to get all 10."],
    ["Can I switch plans later?", "Yes. Reply to any delivery email to switch states or move between Single State and National, or to cancel anytime."],
    ["Which states does National include?", "National ($" + PRICE_NATIONAL + "/mo) includes 10 live states today: CA, NY, VA, TX, PA, CT, IN, WA, CO, and MO, with more states on the way. Subscribe directly through secure Stripe checkout."],
  ];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Pricing", "/pricing/"]]) + "<h1>Pricing</h1><p class=\"lead\">Two plans: Single State ($" + PRICE_STATE + "/mo) for any one of the 10 live states, or National ($" + PRICE_NATIONAL + "/mo) for all 10.</p></div></section>\n<section><div class=\"wrap\">" + pricingCards() + '<p class="muted" id="checkout-setup">Checkout links are Stripe test-mode links until launch.</p></div></section>\n' + csvColumnsSection() + '<section class="alt"><div class="wrap"><h2>Pricing FAQ</h2>' + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/pricing/", title: "Pricing – Single State & National Liquor License Leads | " + BRAND, description: "Single State $" + PRICE_STATE + "/mo for any one of 10 live states, or National $" + PRICE_NATIONAL + "/mo for all 10. Daily liquor license application lead files.", body,
    schemas: [breadcrumb([["Home", "/"], ["Pricing", "/pricing/"]]), faqSchema(faqs), productSchema("/pricing/")] });
}

// ---------------- Methodology ----------------
function methodologyPage() {
  const rows = STATES.map((st) => { const d = stateData(st); return "<tr><td><a href=\"" + statePath(st) + "\">" + esc(st.name) + "</a></td><td>" + esc(st.agency) + " (" + esc(st.acronym) + ")</td><td>" + kindBadge(st) + "</td><td>" + fmt(d.count) + "</td><td>" + esc(d.refreshStatus || "") + "</td><td>" + esc(st.quirks) + "</td></tr>"; }).join("\n");
  const faqs = [["Do you publish full lead lists publicly?", "No. Public pages show only aggregate counts and up to 5 redacted sample rows with masked business names. Full lists are delivered only to paying subscribers by email."]];
  const body = '<section class="hero small"><div class="wrap">' + crumbsHtml([["Home", "/"], ["Methodology", "/methodology/"]]) + "<h1>Data &amp; methodology</h1><p class=\"lead\">How " + esc(BRAND) + " collects, filters, and protects liquor license data from 10 official state sources.</p></div></section>\n" +
    '<section><div class="wrap"><div class="table-wrap"><table><thead><tr><th>State</th><th>Agency</th><th>Feed type</th><th>Records</th><th>Refresh</th><th>Filtering notes</th></tr></thead><tbody>' + rows + "</tbody></table></div>\n" +
    '<div class="prose"><h2>Daily refresh</h2><p>Every day at about 8:15 a.m. Eastern, an automated job downloads each official feed, applies state-specific filters, and rebuilds the public counts. If one agency\'s server fails, that state keeps its last-known-good counts and is marked as such.</p><h2>Public vs. subscriber data</h2><p>The public site stores only aggregate counts, top areas, permit-type breakdowns, and 5 masked sample rows per state and metro. Full rows with street addresses are never committed to the public site.</p><h2>Pending vs. newly issued</h2><p>Eight states publish pending or new applications. Colorado and Missouri publish recently approved or newly issued licenses; these are always labeled newly issued.</p></div></div></section>\n<section class="alt"><div class="wrap">' + faqHtml(faqs) + "</div></section>";
  return layout({ path: "/methodology/", title: "Data & Methodology – 10 Official State Liquor License Sources | " + BRAND, description: "How Liquor Permit Leads collects and filters pending liquor license applications from 10 official state agencies, with per-state filtering notes and refresh status.", body,
    schemas: [breadcrumb([["Home", "/"], ["Methodology", "/methodology/"]]), faqSchema(faqs), datasetSchema(BRAND + " methodology", "Sources and filtering for 10 state liquor license feeds.", "/methodology/", N.allTotal, "United States")] });
}

function notFoundPage() {
  return layout({ path: "/404.html", title: "Page not found | " + BRAND, description: "The page you requested was not found.", noindex: true, body: '<section class="hero"><div class="wrap"><h1>Page not found</h1><p><a href="/">Go to the homepage</a> or <a href="/states/">browse states</a>.</p></div></section>' });
}

function legacyRedirect(from, to, label) {
  const html = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + esc(label) + " has moved | " + esc(BRAND) + '</title>\n<meta name="description" content="' + esc(label) + " page has moved to " + esc(to) + ' on ' + esc(BRAND) + '.">\n' +
    '<link rel="canonical" href="' + SITE + to + '">\n<meta name="robots" content="noindex,follow">\n<meta http-equiv="refresh" content="0; url=' + to + '">\n<link rel="stylesheet" href="/styles.css">\n<meta property="og:title" content="' + esc(label) + ' has moved">\n</head>\n<body><main class="wrap" style="padding:60px 0"><h1>' + esc(label) + ' has moved</h1><p>Continue to <a href="' + to + '">' + esc(label) + " on " + esc(BRAND) + "</a>.</p></main></body></html>\n";
  return html;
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
await write("methodology/index.html", methodologyPage());
await write("404.html", notFoundPage());

// Backwards-compatible legacy Texas routes
const tx = STATES[0];
const redirects = [];
for (const m of tx.metros.filter((x) => x.legacy)) {
  const slug = m.legacy.replace(/\//g, "");
  await write(slug + "/index.html", legacyRedirect("/" + slug + "/", metroPath(tx, m), m.name + " pending TABC applications"));
  redirects.push("/" + slug + "/ " + metroPath(tx, m) + " 301");
  redirects.push("/" + slug + " " + metroPath(tx, m) + " 301");
}
await write("texas-statewide/index.html", legacyRedirect("/texas-statewide/", statePath(tx), "Texas statewide pending TABC applications"));
redirects.push("/texas-statewide/ " + statePath(tx) + " 301");
redirects.push("/texas-statewide " + statePath(tx) + " 301");
await write("_redirects", redirects.join("\n") + "\n");

for (const f of ["styles.css", "preview.js", "states.js", "lead-form.js"]) await cp(path.join(root, "site", f), path.join(dist, f));
await write("data/states-summary.json", JSON.stringify(DATA, null, 2) + "\n");
if (LEGACY) {
  // Public copy omits raw portal/API URLs; keep plain-text source name only.
  const pub = JSON.parse(JSON.stringify(LEGACY));
  if (pub.source) { delete pub.source.api; delete pub.source.page; delete pub.source.datasetId; }
  await write("data/public-summary.json", JSON.stringify(pub, null, 2) + "\n");
}

const today = DATA.generatedAt.slice(0, 10);
await write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + pages.map((p) => "  <url><loc>" + SITE + p.path + "</loc><lastmod>" + today + "</lastmod></url>").join("\n") + "\n</urlset>\n");
await write("robots.txt", "User-agent: *\nAllow: /\nDisallow: /api/\n\n# AI search crawlers are welcome to index public pages\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nSitemap: " + SITE + "/sitemap.xml\n");

const llms = "# " + BRAND + " (" + TARGET_DOMAIN + ")\n\n> " + BRAND + " publishes daily lead lists of pending liquor license and permit applications from official state alcohol agencies, for POS, insurance, distributor, kitchen equipment, and other hospitality vendors. Current site: " + SITE + "/\n\n" +
  "Live counts as of " + genDate + ": " + fmt(N.pendingTotal) + " pending applications across " + N.pendingStates + " states; " + fmt(N.newlyIssuedTotal) + " newly issued licenses in Colorado and Missouri (newly issued, NOT pending). Total " + fmt(N.allTotal) + " records.\n\n" +
  "## States and official agencies\n\n" + STATES.map((st) => { const d = stateData(st); return "- [" + st.name + "](" + SITE + statePath(st) + "): " + st.agency + " (" + st.acronym + "), " + (isIssued(st) ? "newly issued licenses" : "pending applications") + ", " + fmt(d.count) + " records, compiled from official " + st.acronym + " filings"; }).join("\n") +
  "\n\n## Metro and county pages\n\n" + ALL_METROS.map(({ st, m }) => "- [" + m.label + ", " + st.name + "](" + SITE + metroPath(st, m) + "): " + fmt(metroData(st, m).count) + " " + nounFor(st)).join("\n") +
  "\n\n## Key pages\n\n- [Home](" + SITE + "/)\n- [State directory](" + SITE + "/states/)\n- [Get Free Sample List](" + SITE + "/free-sample/)\n- [Pricing](" + SITE + "/pricing/): Single State $" + PRICE_STATE + "/mo (any one of the 10 live states), National $" + PRICE_NATIONAL + "/mo (10 live states: CA, NY, VA, TX, PA, CT, IN, WA, CO, MO; more on the way)\n- [Data & methodology](" + SITE + "/methodology/)\n\n## Notes\n\n- Public pages show aggregate counts and redacted samples only.\n- Colorado and Missouri data are newly issued licenses and are never described as pending.\n";
await write("llms.txt", llms);
await write("og-image.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#14213d"/><rect x="80" y="80" width="90" height="90" rx="20" fill="#d9a441"/><text x="125" y="142" font-family="Georgia,serif" font-size="48" font-weight="700" fill="#14213d" text-anchor="middle">LP</text><text x="190" y="140" font-family="Georgia,serif" font-size="52" fill="#ffffff">' + BRAND + '</text><text x="80" y="330" font-family="Georgia,serif" font-size="72" fill="#ffffff">Pending liquor license</text><text x="80" y="415" font-family="Georgia,serif" font-size="72" fill="#ffffff">leads in 10 states</text><text x="80" y="520" font-family="Arial,sans-serif" font-size="40" fill="#d9a441">' + fmt(N.pendingTotal) + " pending applications · updated daily</text></svg>");
await write("favicon.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#14213d"/><text x="16" y="22" font-family="Georgia,serif" font-size="14" font-weight="700" fill="#d9a441" text-anchor="middle">LP</text></svg>');
await write("_headers", "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n\n/data/*\n  Cache-Control: public, max-age=300\n");

console.log("Built " + pages.length + " indexable pages (" + stateCount + " state hubs, " + metroCount + " metro pages, free-sample hub) + legacy redirects into dist/ for " + SITE);
