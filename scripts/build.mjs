#!/usr/bin/env node
// Builds the static LoneStarPour Leads site into dist/ from data/public-summary.json.
// Only redacted public data is copied into dist/.
import { mkdir, readFile, writeFile, rm, cp, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { METROS } from "./lib/tabc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const cfg = JSON.parse(await readFile(path.join(root, "site", "config.json"), "utf8"));
const SITE = (process.env.SITE_URL || cfg.siteUrl).replace(/\/$/, "");
const BRAND = cfg.brand;
const summary = JSON.parse(await readFile(path.join(root, "data", "public-summary.json"), "utf8"));

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("en-US");
const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "America/Chicago" }) : "";
const genDate = fmtDate(summary.generatedAt);
const srcDate = fmtDate(summary.source.sourceUpdatedAt || summary.generatedAt);
const S = summary.statewide;
const pages = [];

function checkout(plan, metro) {
  const base = plan === "statewide" ? cfg.stripeStatewideLink : cfg.stripeMetroLink;
  if (!base) return "/pricing/#checkout-setup";
  const ref = plan === "statewide" ? "statewide" : metro || "choose";
  return base + (base.includes("?") ? "&" : "?") + "client_reference_id=" + encodeURIComponent(ref);
}
const checkoutAttrs = (href) => href.startsWith("http") ? ' rel="noopener" data-checkout="stripe"' : "";
function jsonLd(obj) {
  return '<script type="application/ld+json">' + JSON.stringify(obj).replace(/</g, "\\u003c") + "</script>";
}
const org = {
  "@type": "Organization",
  "@id": SITE + "/#org",
  name: BRAND,
  url: SITE + "/",
  logo: SITE + "/og-image.svg",
  description: "Daily lead lists of pending Texas alcoholic beverage license applications, sourced from official Texas Alcoholic Beverage Commission open data.",
};

function layout({ path: p, title, description, body, schemas = [], nav = p }) {
  const url = SITE + p;
  pages.push({ path: p, title, description });
  const navItems = [["/", "Home"], ["/texas-statewide/", "Statewide"], ["/pricing/", "Pricing"], ["/methodology/", "Methodology"]];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(BRAND)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/og-image.svg">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${SITE}/og-image.svg">
<meta name="theme-color" content="#14213d">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
<link rel="alternate" type="text/plain" title="LLMs" href="/llms.txt">
${schemas.map(jsonLd).join("\n")}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site"><div class="wrap nav">
<a class="brand" href="/"><span class="mark">LP</span><span>${esc(BRAND)}<small>Texas pre-opening liquor license leads</small></span></a>
<nav class="main" aria-label="Main">
${navItems.map(([h, t]) => `<a href="${h}"${nav === h ? ' aria-current="page"' : ""}>${t}</a>`).join("\n")}
<a class="btn btn-primary" href="/pricing/">Subscribe</a>
</nav>
</div></header>
<main id="main">
${body}
</main>
<footer class="site"><div class="wrap">
<div class="foot-grid">
<div><h4>${esc(BRAND)}</h4><p>Daily lists of pending Texas liquor license and permit applications for hospitality vendors: POS, distributors, insurance, commercial kitchen equipment, merchant services, signage, and more.</p></div>
<div><h4>Metro leads</h4><ul>
${METROS.map((m) => `<li><a href="/${m.slug}/">${m.name} pending applications</a></li>`).join("\n")}
<li><a href="/texas-statewide/">Texas statewide</a></li>
</ul></div>
<div><h4>Product</h4><ul><li><a href="/pricing/">Pricing</a></li><li><a href="/methodology/">Data &amp; methodology</a></li><li><a href="/#preview">Free preview</a></li><li><a href="/llms.txt">llms.txt</a></li></ul></div>
<div><h4>Source</h4><ul><li><a href="${summary.source.page}" rel="noopener">Texas Open Data: pending TABC applications</a></li><li><a href="https://www.tabc.texas.gov/services/tabc-licenses-permits/tabc-license-permit-types/" rel="noopener">TABC license types</a></li></ul></div>
</div>
<p class="legal">${esc(BRAND)} is an independent data service and is not affiliated with, endorsed by, or operated by the Texas Alcoholic Beverage Commission (TABC) or the State of Texas. Data is republished from public Texas open data records and may contain errors or change as applications are reviewed. Use lead data in compliance with applicable marketing, privacy, and anti-spam laws. &copy; ${new Date().getFullYear()} ${esc(BRAND)}.</p>
</div></footer>
<script src="/preview.js" defer></script>
</body>
</html>
`;
}

function faqSchema(faqs) {
  return { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) };
}
function faqHtml(faqs) {
  return faqs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join("\n");
}
function datasetSchema(name, description, p, count, area) {
  return {
    "@context": "https://schema.org", "@type": "Dataset", name, description, url: SITE + p,
    creator: { "@id": SITE + "/#org" }, isBasedOn: summary.source.page, dateModified: summary.generatedAt,
    spatialCoverage: { "@type": "AdministrativeArea", name: area },
    keywords: ["Texas liquor license", "TABC pending applications", "pre-opening restaurant leads", "bar leads", "hospitality sales leads"],
    variableMeasured: ["Filing date", "Trade name", "License type", "City", "County", "Application status"],
    size: `${count} pending applications`, isAccessibleForFree: false,
  };
}
function productSchema(p) {
  const offer = (name, price) => ({
    "@type": "Offer", name, price: price.toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock", url: SITE + "/pricing/",
    priceSpecification: { "@type": "UnitPriceSpecification", price: price.toFixed(2), priceCurrency: "USD", billingDuration: "P1M", unitText: "month" },
  });
  return {
    "@context": "https://schema.org", "@type": "Product",
    name: `${BRAND} – Texas Pending Liquor License Application Leads`,
    description: "Monthly CSV subscription listing pending Texas alcoholic beverage license applications with trade name, owner/legal entity, street address, city, county, ZIP, license type, status, and filing date. Delivered by email daily.",
    brand: { "@type": "Brand", name: BRAND }, url: SITE + p, image: SITE + "/og-image.svg", category: "B2B sales leads / business data",
    offers: [offer("Single Metro – monthly", cfg.priceMetro), offer("Texas Statewide – monthly", cfg.priceStatewide)],
  };
}
function breadcrumb(items) {
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + p })) };
}
function sampleTable(rows, id = "") {
  return `<div class="table-wrap"><table${id ? ` id="${id}"` : ""}>
<thead><tr><th>Filed</th><th>Trade name</th><th>License type</th><th>City</th><th>County</th><th>Status</th><th>Address &amp; owner</th></tr></thead>
<tbody>
${rows.map((r) => `<tr><td>${esc(r.filed)}</td><td>${esc(r.tradeName)}</td><td><span class="tag">${esc(r.licenseType)}</span> ${esc(r.licenseName)}</td><td>${esc(r.city)}</td><td>${esc(r.county)}</td><td>${esc(r.status)}</td><td class="locked">Subscribers only</td></tr>`).join("\n")}
</tbody></table></div>`;
}
function licenseBars(types, limit = 8) {
  const top = types.slice(0, limit);
  const max = Math.max(...top.map((t) => t.count), 1);
  return `<div class="bars">${top.map((t) => `<div class="bar"><span><span class="tag${t.subordinate ? " sub" : ""}">${esc(t.code)}</span> ${esc(t.name)}</span><span class="track"><span class="fill" style="width:${Math.round((t.count / max) * 100)}%"></span></span><b>${fmt(t.count)}</b></div>`).join("")}</div>`;
}
function pricingCards(metroSlug) {
  const m = checkout("metro", metroSlug);
  const s = checkout("statewide");
  return `<div class="price-grid">
<div class="price"><h3>Single Metro</h3><div class="amt">$${cfg.priceMetro}<small>/month</small></div><p class="muted">Every pending application in one metro county, full details.</p>
<ul><li>Choose Houston (Harris), Dallas, Austin (Travis), San Antonio (Bexar), or Fort Worth (Tarrant)</li><li>Full CSV: trade name, owner/legal entity, street address, ZIP</li><li>Daily email refresh with newly filed applications</li><li>Cancel anytime</li></ul>
<a class="btn btn-outline" href="${esc(m)}"${checkoutAttrs(m)}>Subscribe – Single Metro</a></div>
<div class="price featured"><span class="badge">Best value</span><h3>Texas Statewide</h3><div class="amt">$${cfg.priceStatewide}<small>/month</small></div><p class="muted">Every pending application across all Texas counties.</p>
<ul><li>All ${fmt(S.total)} pending applications statewide, updated daily</li><li>Full CSV: trade name, owner/legal entity, street address, ZIP</li><li>Primary vs. subordinate (certificate) flag and license type names</li><li>Cancel anytime</li></ul>
<a class="btn btn-primary" href="${esc(s)}"${checkoutAttrs(s)}>Subscribe – Statewide</a></div>
</div>
<p class="note">Pay by card or ACH bank debit (US bank account) through secure Stripe checkout. Prices in USD.</p>`;
}

const HOME_FAQ = [
  ["What is a pending liquor license application lead?", `A pending liquor license application is a filing with the Texas Alcoholic Beverage Commission (TABC) for a new alcohol license or permit that has not yet been issued. Businesses such as new bars, restaurants, breweries, convenience stores, and liquor stores file these applications before they open or start selling alcohol, so the filings are an early signal of new hospitality locations. As of ${genDate}, TABC listed ${fmt(S.total)} pending original applications statewide.`],
  ["Where does LoneStarPour Leads get its data?", "Every record comes from the official Texas Open Data Portal dataset “Pending Original New Primary and Subordinate License Application(s)” (dataset mxm5-tdpj), published by the Texas Alcoholic Beverage Commission and refreshed daily. We do not scrape third-party sites or estimate counts."],
  ["How often is the list updated?", `Our sync runs every day after TABC refreshes the dataset. The data behind this site was last refreshed by the source on ${srcDate}. Subscribers receive an updated CSV by email each day.`],
  ["What is included in the paid CSV?", "Application ID, license type code and name, whether the filing is a primary license or a subordinate certificate (such as a Food and Beverage Certificate or Late Hours Certificate), application status, filing date, trade name, owner/legal entity, street address, city, county, state, and ZIP."],
  ["Why are addresses and owners hidden in the preview?", "The free preview shows filing date, trade name, license type, city, county, and status so you can judge the quality and freshness of the data. Street addresses, ZIP codes, and owner/legal entity names are included only in the subscriber CSV."],
  ["How much does it cost?", `Single Metro is $${cfg.priceMetro} per month for one metro county (Houston/Harris, Dallas, Austin/Travis, San Antonio/Bexar, or Fort Worth/Tarrant). Texas Statewide is $${cfg.priceStatewide} per month for every Texas county. Both can be paid by card or ACH bank debit.`],
  ["Who uses pre-opening liquor license leads?", "POS and payments providers, beer, wine, and spirits distributors, hospitality insurance agents, commercial kitchen and bar equipment dealers, merchant services and ATM providers, signage and security companies, linen and uniform services, food suppliers, and commercial real estate brokers."],
  ["Is a pending application guaranteed to become an open business?", "No. Applications can be withdrawn, protested, or denied, and some filings are subordinate certificates or temporary event permits for existing businesses. We include the license type and status for every row so you can filter to the filings that fit your target customer."],
];

function homePage() {
  const metroCards = METROS.map((m) => {
    const d = summary.metros[m.slug];
    return `<a class="metro" href="/${m.slug}/"><div class="n">${fmt(d.total)}</div><div class="t">${esc(m.label)}</div><div class="s">${fmt(d.primaryApplications)} primary applications · ${fmt(d.filedLast30Days)} filed in last 30 days</div></a>`;
  }).join("\n");
  const body = `
<section class="hero"><div class="wrap hero-grid">
<div>
<div class="eyebrow"><span class="dot"></span> Live TABC data · updated ${esc(srcDate)}</div>
<h1>Find Texas bars and restaurants before they open.</h1>
<p class="lead">${esc(BRAND)} turns the Texas Alcoholic Beverage Commission's daily list of pending liquor license applications into a clean, ready-to-use lead file for hospitality vendors. Reach new venues while they are still choosing POS systems, distributors, insurance, and equipment.</p>
<div class="cta-row"><a class="btn btn-primary" href="/pricing/">See plans from $${cfg.priceMetro}/mo</a><a class="btn btn-outline" href="#preview">View free preview</a></div>
</div>
<aside class="stat-card" aria-label="Live statewide pending applications">
<div class="big">${fmt(S.total)}</div>
<div class="lbl">pending TABC license applications statewide</div>
<div class="mini-stats">
<div><b>${fmt(S.primaryApplications)}</b><span>primary license applications</span></div>
<div><b>${fmt(S.filedLast30Days)}</b><span>filed in the last 30 days</span></div>
<div><b>${fmt(S.retailVenueApplications)}</b><span>retail venue license types</span></div>
<div><b>${fmt(S.countyCount)}</b><span>Texas counties represented</span></div>
</div>
<p class="src">Source: Texas Open Data, TABC pending applications (mxm5-tdpj). Synced ${esc(genDate)}.</p>
</aside>
</div></section>

<section class="alt"><div class="wrap">
<div class="section-head"><h2>Pending applications by Texas metro</h2><p class="muted">Live counts from the latest TABC refresh. Each metro page lists the county's top license types and a redacted sample of recent filings.</p></div>
<div class="metro-grid">
${metroCards}
<a class="metro" href="/texas-statewide/"><div class="n">${fmt(S.total)}</div><div class="t">Texas statewide</div><div class="s">${fmt(S.countyCount)} counties · ${fmt(S.filedLast30Days)} filed in last 30 days</div></a>
</div>
</div></section>

<section id="preview"><div class="wrap">
<div class="section-head"><h2>Free redacted preview</h2><p class="muted">The most recent pending filings. Filter by county or license type. Street address, ZIP, and owner details are included in the subscriber CSV.</p></div>
<div class="filters">
<label for="filter-county">County</label><select id="filter-county"><option value="all">All counties (latest statewide)</option></select>
<label for="filter-type">License type</label><select id="filter-type"><option value="all">All license types</option></select>
<label for="filter-q" class="skip">Search</label><input type="search" id="filter-q" placeholder="Search trade name or city">
<span class="note" id="preview-count"></span>
</div>
${sampleTable(S.samples.slice(0, 25), "preview-table")}
<p class="note">Preview rows are redacted samples. Counties outside the tracked metros show only rows that appear in the latest statewide sample.</p>
</div></section>

<section class="alt"><div class="wrap">
<div class="section-head"><h2>Built for vendors who sell to new hospitality businesses</h2></div>
<div class="grid-3">
<div class="card"><h3>POS, payments &amp; merchant services</h3><p>New bars and restaurants choose their POS and card processing before opening day. Pending filings give you weeks of lead time.</p></div>
<div class="card"><h3>Beer, wine &amp; spirits distributors</h3><p>See which new Mixed Beverage, wine and malt beverage, and package store applicants are coming to your territory.</p></div>
<div class="card"><h3>Insurance, equipment &amp; services</h3><p>Hospitality insurance, commercial kitchen and bar equipment, signage, security, linen, and food supply teams can reach owners early.</p></div>
</div>
</div></section>

<section><div class="wrap">
<div class="section-head"><h2>How it works</h2></div>
<div class="grid-3">
<div class="card"><h3>1. Daily official data pull</h3><p>Every day we pull the full pending-application dataset published by TABC on the Texas Open Data Portal.</p></div>
<div class="card"><h3>2. Clean, labeled CSV</h3><p>License codes are translated into plain-English license names, and primary licenses are flagged separately from subordinate certificates.</p></div>
<div class="card"><h3>3. Delivered to your inbox</h3><p>Subscribe through Stripe checkout (card or ACH). Your first CSV arrives right away, then a refreshed file every day.</p></div>
</div>
</div></section>

<section class="alt" id="pricing"><div class="wrap">
<div class="section-head"><h2>Simple monthly pricing</h2><p class="muted">No contracts. Cancel anytime.</p></div>
${pricingCards()}
</div></section>

<section id="faq"><div class="wrap">
<div class="section-head"><h2>Frequently asked questions</h2></div>
<div class="prose">
${faqHtml(HOME_FAQ)}
</div>
</div></section>
`;
  return layout({
    path: "/",
    title: `Texas Pending Liquor License Leads – New Bar & Restaurant Filings | ${BRAND}`,
    description: `${fmt(S.total)} pending Texas TABC liquor license applications today. Daily pre-opening leads for POS, distributors, insurance & equipment vendors. From $${cfg.priceMetro}/mo.`,
    body,
    schemas: [
      { "@context": "https://schema.org", "@graph": [org, { "@type": "WebSite", "@id": SITE + "/#website", url: SITE + "/", name: BRAND, publisher: { "@id": SITE + "/#org" } }] },
      datasetSchema("Texas Pending Alcoholic Beverage License Applications", `Daily redacted summary of ${S.total} pending original TABC license and permit applications across Texas, with counts by county and license type.`, "/", S.total, "Texas"),
      productSchema("/"),
      faqSchema(HOME_FAQ),
    ],
  });
}


const METRO_COPY = {
  houston: {
    title: "Houston Pending Liquor License Leads (Harris County)",
    intro: "Harris County is the largest county in Texas and home to Houston's dense restaurant, bar, and nightlife scene, from the Heights and Montrose to EaDo, Midtown, and the Energy Corridor.",
    detail: "Houston-area hospitality vendors covering Harris County can use pending TABC filings to spot new bars, restaurants, lounges, and stores before opening, including filings in Houston, Humble, Baytown, Pasadena, and Katy.",
  },
  dallas: {
    title: "Dallas Pending Liquor License Leads (Dallas County)",
    intro: "Dallas County includes downtown Dallas, Deep Ellum, Uptown, Oak Lawn, and the Bishop Arts District, plus inner suburbs such as Irving, Garland, Richardson, and Mesquite.",
    detail: "Vendors selling into Dallas can track new Mixed Beverage and Food and Beverage Certificate filings to reach operators while they are still building out.",
  },
  austin: {
    title: "Austin Pending Liquor License Leads (Travis County)",
    intro: "Travis County covers Austin and nearby communities such as Pflugerville, Lakeway, and Bee Cave, a market known for bars, live-music venues, breweries, and restaurants.",
    detail: "Austin-area POS providers, distributors, and equipment dealers can use pending applications to identify new venues before they open their doors.",
  },
  "san-antonio": {
    title: "San Antonio Pending Liquor License Leads (Bexar County)",
    intro: "Bexar County includes San Antonio and communities such as Converse, Leon Valley, and Live Oak, with strong demand from restaurants, bars, and tourism-driven hospitality.",
    detail: "San Antonio vendors can follow pending TABC filings to find new hospitality businesses early in the opening process.",
  },
  "fort-worth": {
    title: "Fort Worth Pending Liquor License Leads (Tarrant County)",
    intro: "Tarrant County includes Fort Worth, Arlington, Keller, and parts of Grand Prairie, with busy entertainment districts such as the Fort Worth Stockyards, Sundance Square, and Arlington's entertainment district.",
    detail: "Fort Worth and Tarrant County vendors can use pending applications to reach new bars, restaurants, and stores before opening.",
  },
};

function metroPage(m) {
  const d = summary.metros[m.slug];
  const c = METRO_COPY[m.slug];
  const p = `/${m.slug}/`;
  const top = d.licenseTypes.slice(0, 3).map((t) => `${t.name} (${t.code}, ${t.count})`).join(", ");
  const faqs = [
    [`How many liquor license applications are pending in ${m.county} County?`, `As of ${genDate}, the Texas Alcoholic Beverage Commission listed ${fmt(d.total)} pending original license applications in ${m.county} County (${m.name} area), of which ${fmt(d.primaryApplications)} are primary licenses and ${fmt(d.subordinateApplications)} are subordinate certificates or authorities. ${fmt(d.filedLast30Days)} were filed in the last 30 days.`],
    [`Which license types are most common among pending ${m.name} applications?`, top ? `The most common pending license types in ${m.county} County are ${top}.` : `No pending applications are currently listed for ${m.county} County.`],
    [`What does the ${m.name} lead file include?`, `The Single Metro subscription for ${m.label} includes every pending application in ${m.county} County with application ID, license type and name, primary/subordinate flag, status, filing date, trade name, owner/legal entity, street address, city, and ZIP, delivered daily as a CSV.`],
  ];
  const body = `
<section class="hero"><div class="wrap">
<p class="crumbs"><a href="/">Home</a> / <a href="/texas-statewide/">Texas</a> / ${esc(m.name)}</p>
<div class="eyebrow"><span class="dot"></span> Live TABC data · updated ${esc(srcDate)}</div>
<h1>${esc(c.title)}</h1>
<p class="lead">${esc(c.intro)} As of ${esc(genDate)}, there are <strong>${fmt(d.total)} pending TABC license applications</strong> in ${esc(m.county)} County.</p>
<div class="cta-row"><a class="btn btn-primary" href="${esc(checkout("metro", m.slug))}"${checkoutAttrs(checkout("metro", m.slug))}>Get ${esc(m.name)} leads – $${cfg.priceMetro}/mo</a><a class="btn btn-outline" href="/texas-statewide/">Compare statewide</a></div>
<div class="kpis">
<div class="kpi"><b>${fmt(d.total)}</b><span>pending applications</span></div>
<div class="kpi"><b>${fmt(d.primaryApplications)}</b><span>primary license applications</span></div>
<div class="kpi"><b>${fmt(d.filedLast30Days)}</b><span>filed in last 30 days</span></div>
<div class="kpi"><b>${fmt(d.retailVenueApplications)}</b><span>retail venue license types</span></div>
</div>
</div></section>

<section class="alt"><div class="wrap grid-2">
<div><h2>Top license types in ${esc(m.county)} County</h2><p class="muted">Pending applications by TABC license or permit type. Highlighted codes are subordinate certificates attached to a primary license.</p>${licenseBars(d.licenseTypes)}</div>
<div><h2>Top cities in ${esc(m.county)} County filings</h2>
<div class="table-wrap"><table><thead><tr><th>City</th><th class="num">Pending</th></tr></thead><tbody>
${d.topCities.map((x) => `<tr><td>${esc(x.city)}</td><td class="num">${fmt(x.count)}</td></tr>`).join("\n")}
</tbody></table></div></div>
</div></section>

<section><div class="wrap">
<div class="section-head"><h2>Recent pending ${esc(m.name)}-area applications (redacted preview)</h2><p class="muted">Street address, ZIP, and owner/legal entity are included for subscribers.</p></div>
${sampleTable(d.samples)}
</div></section>

<section class="alt"><div class="wrap prose">
<h2>Why track pending liquor licenses in ${esc(m.name)}?</h2>
<p>${esc(c.detail)}</p>
<p>A TABC application is typically filed weeks before a venue can legally sell alcohol, which makes pending filings one of the earliest public signals that a new hospitality business is on the way. ${esc(BRAND)} refreshes this list every day from the official Texas Open Data feed, so new filings appear while they are still in review.</p>
<div class="callout"><strong>Metro definition:</strong> The ${esc(m.name)} plan covers pending applications whose TABC county is ${esc(m.county)} County. Nearby counties are included in the <a href="/texas-statewide/">Texas Statewide</a> plan.</div>
<h2>${esc(m.name)} pricing</h2>
${pricingCards(m.slug)}
<h2>${esc(m.name)} FAQ</h2>
${faqHtml(faqs)}
</div></section>
`;
  return layout({
    path: p,
    title: `${c.title} – ${fmt(d.total)} Pending | ${BRAND}`,
    description: `${fmt(d.total)} pending TABC liquor license applications in ${m.county} County (${m.name}) as of ${genDate}. Daily pre-opening bar & restaurant leads with full addresses for subscribers.`,
    body,
    nav: "",
    schemas: [
      datasetSchema(`Pending TABC License Applications – ${m.label}`, `Daily count and redacted preview of pending original TABC license applications in ${m.county} County, Texas.`, p, d.total, `${m.county} County, Texas`),
      productSchema(p),
      faqSchema(faqs),
      breadcrumb([["Home", "/"], ["Texas statewide", "/texas-statewide/"], [m.name, p]]),
      { "@context": "https://schema.org", ...org },
    ],
  });
}

function statewidePage() {
  const p = "/texas-statewide/";
  const faqs = [
    ["How many liquor license applications are pending in Texas?", `As of ${genDate}, TABC listed ${fmt(S.total)} pending original new license applications statewide, including ${fmt(S.primaryApplications)} primary licenses and ${fmt(S.subordinateApplications)} subordinate certificates, across ${fmt(S.countyCount)} Texas counties.`],
    ["Which Texas counties have the most pending liquor license applications?", `The leading counties are ${summary.counties.slice(0, 5).map((c) => `${c.county} (${c.total})`).join(", ")}.`],
  ];
  const body = `
<section class="hero"><div class="wrap">
<p class="crumbs"><a href="/">Home</a> / Texas statewide</p>
<div class="eyebrow"><span class="dot"></span> Live TABC data · updated ${esc(srcDate)}</div>
<h1>Texas Statewide Pending Liquor License Applications</h1>
<p class="lead">Every pending original alcoholic beverage license application filed with the Texas Alcoholic Beverage Commission, statewide. As of ${esc(genDate)}: <strong>${fmt(S.total)} pending applications</strong> in ${fmt(S.countyCount)} Texas counties.</p>
<div class="cta-row"><a class="btn btn-primary" href="${esc(checkout("statewide"))}"${checkoutAttrs(checkout("statewide"))}>Get statewide leads – $${cfg.priceStatewide}/mo</a><a class="btn btn-outline" href="/methodology/">How the data works</a></div>
<div class="kpis">
<div class="kpi"><b>${fmt(S.total)}</b><span>pending applications</span></div>
<div class="kpi"><b>${fmt(S.primaryApplications)}</b><span>primary license applications</span></div>
<div class="kpi"><b>${fmt(S.filedLast30Days)}</b><span>filed in last 30 days</span></div>
<div class="kpi"><b>${fmt(S.countyCount)}</b><span>Texas counties</span></div>
</div>
</div></section>

<section class="alt"><div class="wrap grid-2">
<div><h2>Pending applications by county</h2>
<div class="table-wrap"><table><thead><tr><th>County</th><th class="num">Pending</th><th class="num">Primary</th><th class="num">Filed last 30 days</th></tr></thead><tbody>
${summary.counties.map((c) => `<tr><td>${esc(c.county)}</td><td class="num">${fmt(c.total)}</td><td class="num">${fmt(c.primaryApplications)}</td><td class="num">${fmt(c.filedLast30Days)}</td></tr>`).join("\n")}
</tbody></table></div></div>
<div><h2>Statewide license type mix</h2>${licenseBars(S.licenseTypes, 12)}
<h2 style="margin-top:28px">Metro pages</h2>
<ul>${METROS.map((m) => `<li><a href="/${m.slug}/">${esc(m.label)}</a>: ${fmt(summary.metros[m.slug].total)} pending</li>`).join("")}</ul></div>
</div></section>

<section><div class="wrap">
<div class="section-head"><h2>Latest statewide filings (redacted preview)</h2></div>
${sampleTable(S.samples.slice(0, 25))}
</div></section>

<section class="alt"><div class="wrap prose">
<h2>Statewide plan</h2>
${pricingCards()}
<h2>Statewide FAQ</h2>
${faqHtml(faqs)}
</div></section>
`;
  return layout({
    path: p,
    title: `Texas Statewide Pending Liquor License Applications by County | ${BRAND}`,
    description: `${fmt(S.total)} pending TABC liquor license applications across ${fmt(S.countyCount)} Texas counties as of ${genDate}. County-by-county counts and daily statewide lead CSV for $${cfg.priceStatewide}/mo.`,
    body,
    schemas: [
      datasetSchema("Texas Pending TABC License Applications by County", "County-by-county counts of pending original TABC license applications across Texas.", p, S.total, "Texas"),
      productSchema(p),
      faqSchema(faqs),
      breadcrumb([["Home", "/"], ["Texas statewide", p]]),
    ],
  });
}


function pricingPage() {
  const p = "/pricing/";
  const setupNeeded = !cfg.stripeMetroLink || !cfg.stripeStatewideLink;
  const faqs = [
    ["Can I pay by ACH bank transfer?", "Yes. Checkout runs on Stripe and accepts credit/debit cards and ACH Direct Debit from a US bank account when ACH is enabled on the payment link."],
    ["How do I receive the leads?", "After checkout, you receive a welcome email with the latest CSV for your plan. A refreshed CSV is emailed every day while your subscription is active."],
    ["How do I choose my metro?", "The Single Metro checkout asks which metro you want: Houston (Harris), Dallas, Austin (Travis), San Antonio (Bexar), or Fort Worth (Tarrant)."],
    ["Can I cancel anytime?", "Yes. Subscriptions are month to month. Reply to any delivery email to cancel, and your subscription will be canceled before the next renewal."],
  ];
  const body = `
<section class="hero"><div class="wrap">
<p class="crumbs"><a href="/">Home</a> / Pricing</p>
<h1>Pricing for Texas pending liquor license leads</h1>
<p class="lead">One flat monthly price for a daily, full-detail CSV of pending TABC applications. ${fmt(S.total)} applications are pending statewide today.</p>
</div></section>
<section class="alt" id="checkout-setup"><div class="wrap">
${pricingCards()}
${setupNeeded ? '<div class="callout"><strong>Checkout is being connected.</strong> Stripe payment links will be active shortly. In the meantime, the free redacted preview on the <a href="/#preview">homepage</a> shows the latest filings.</div>' : ""}
<h2 style="margin-top:36px">What subscribers receive</h2>
<div class="table-wrap"><table><thead><tr><th>Field</th><th>Free preview</th><th>Subscriber CSV</th></tr></thead><tbody>
<tr><td>Filing date, trade name, license type, city, county, status</td><td>Yes (sample rows)</td><td>Yes (every row)</td></tr>
<tr><td>Street address, address line 2, ZIP</td><td>No</td><td>Yes</td></tr>
<tr><td>Owner / legal entity</td><td>No</td><td>Yes</td></tr>
<tr><td>Application ID, primary license ID, subordinate license ID</td><td>No</td><td>Yes</td></tr>
<tr><td>Primary vs. subordinate flag, license type name</td><td>Partial</td><td>Yes</td></tr>
<tr><td>Daily refresh by email</td><td>No</td><td>Yes</td></tr>
</tbody></table></div>
<h2 style="margin-top:36px">Pricing FAQ</h2>
<div class="prose">${faqHtml(faqs)}</div>
</div></section>
`;
  return layout({
    path: p,
    title: `Pricing – Texas Liquor License Leads from $${cfg.priceMetro}/mo | ${BRAND}`,
    description: `Single Metro $${cfg.priceMetro}/mo or Texas Statewide $${cfg.priceStatewide}/mo. Daily CSV of pending TABC liquor license applications with full addresses and owners. Card or ACH.`,
    body,
    schemas: [productSchema(p), faqSchema(faqs), breadcrumb([["Home", "/"], ["Pricing", p]])],
  });
}

function methodologyPage() {
  const p = "/methodology/";
  const faqs = [
    ["How current is the data?", `The Texas Open Data dataset is refreshed by TABC on a daily schedule. Our automated sync pulls the latest file every day; the source data behind this site was last updated on ${srcDate}.`],
    ["What does “pending” include?", `The dataset lists original new primary and subordinate license applications with status “Pending – In Review” (${fmt(S.statuses["Pending – In Review"] || 0)} today) or “Received” (${fmt(S.statuses["Received"] || 0)} today).`],
  ];
  const body = `
<section class="hero"><div class="wrap prose">
<p class="crumbs"><a href="/">Home</a> / Methodology</p>
<h1>Data source and methodology</h1>
<p class="lead">How ${esc(BRAND)} collects, cleans, and publishes pending Texas liquor license application data.</p>
</div></section>
<section class="alt"><div class="wrap prose">
<h2>Official source</h2>
<p>All counts and records come from the Texas Open Data Portal dataset <a href="${summary.source.page}" rel="noopener">“Pending Original New Primary and Subordinate License Application(s)”</a> (dataset ID <code>mxm5-tdpj</code>), published by the Texas Alcoholic Beverage Commission. We read it through the portal's public API (<code>${esc(summary.source.api)}</code>). No records are estimated, modeled, or copied from third-party lead vendors.</p>
<h2>Update schedule</h2>
<p>An automated job runs once per day, downloads every pending application, recomputes counts by county, metro, and license type, and rebuilds the public pages. Subscribers are emailed the refreshed CSV after each successful sync. Source last updated: <strong>${esc(srcDate)}</strong>. Site data generated: <strong>${esc(genDate)}</strong>.</p>
<h2>How records are counted</h2>
<ul>
<li><strong>Statewide total</strong>: every row in the dataset (${fmt(S.total)} as of ${esc(genDate)}), including a small number of out-of-state applicants for permits such as direct shipper or nonresident seller permits.</li>
<li><strong>Primary vs. subordinate</strong>: primary applications are licenses such as a Mixed Beverage Permit (MB). Subordinate applications are certificates or authorities attached to a license, such as a Food and Beverage Certificate (FB) or Late Hours Certificate (LH). A new restaurant often files both, so one venue can appear as two rows.</li>
<li><strong>Metro pages</strong>: each metro is defined by its core county: Houston = Harris, Dallas = Dallas, Austin = Travis, San Antonio = Bexar, Fort Worth = Tarrant.</li>
<li><strong>Filing date</strong>: the TABC submission date on the application.</li>
</ul>
<h2>License type reference</h2>
<div class="table-wrap"><table><thead><tr><th>Code</th><th>License or permit</th><th class="num">Pending statewide</th></tr></thead><tbody>
${S.licenseTypes.map((t) => `<tr><td><span class="tag${t.subordinate ? " sub" : ""}">${esc(t.code)}</span></td><td>${esc(t.name)}${t.subordinate ? " (subordinate)" : ""}</td><td class="num">${fmt(t.count)}</td></tr>`).join("\n")}
</tbody></table></div>
<h2>What is public vs. subscriber-only</h2>
<p>Public pages show aggregate counts and a limited set of redacted sample rows (filing date, trade name, license type, city, county, status). Street addresses, ZIP codes, owner/legal entity names, and application IDs are delivered only to active subscribers by email. They are never included in the public website files.</p>
<h2>How to use pre-opening leads</h2>
<ol>
<li><strong>Filter to your buyer.</strong> Start with retail venue types such as MB, BG, BQ, BE, P, and Q, and decide whether subordinate certificates (FB, LH) matter for your offer.</li>
<li><strong>Prioritize by filing date.</strong> Newer filings are earlier in the build-out and vendor-selection process.</li>
<li><strong>Group by venue.</strong> Rows that share a primary license ID belong to the same location.</li>
<li><strong>Research before outreach.</strong> Confirm the business and use compliant channels; follow CAN-SPAM, telemarketing, and privacy rules.</li>
<li><strong>Track status changes.</strong> Applications leave the pending list once they are issued, withdrawn, or denied, so compare daily files to see movement.</li>
</ol>
<h2>Limitations</h2>
<p>A pending application does not guarantee that a business will open. Records can contain spelling variations, and some filings are temporary event permits or non-retail licenses. County is taken from the address on the application.</p>
<h2>Methodology FAQ</h2>
${faqHtml(faqs)}
</div></section>
`;
  return layout({
    path: p,
    title: `Methodology: TABC Pending Liquor License Data Source & Updates | ${BRAND}`,
    description: `How ${BRAND} sources pending Texas liquor license applications from official TABC open data (mxm5-tdpj), daily update schedule, counting rules, license type codes, and how to use pre-opening leads.`,
    body,
    schemas: [
      datasetSchema("Texas Pending TABC License Applications – Methodology", "Description of the official TABC open data source, update schedule, and counting methodology.", p, S.total, "Texas"),
      faqSchema(faqs),
      breadcrumb([["Home", "/"], ["Methodology", p]]),
    ],
  });
}

function notFoundPage() {
  return layout({
    path: "/404.html",
    title: `Page not found | ${BRAND}`,
    description: "The page you requested could not be found.",
    body: `<section class="hero"><div class="wrap prose"><h1>Page not found</h1><p>Try the <a href="/">homepage</a>, <a href="/texas-statewide/">statewide counts</a>, or <a href="/pricing/">pricing</a>.</p></div></section>`,
  }).replace('<meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large">', '<meta name="robots" content="noindex">');
}

async function write(rel, content) {
  const f = path.join(dist, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await write("index.html", homePage());
for (const m of METROS) await write(`${m.slug}/index.html`, metroPage(m));
await write("texas-statewide/index.html", statewidePage());
await write("pricing/index.html", pricingPage());
await write("methodology/index.html", methodologyPage());
await write("404.html", notFoundPage());

await cp(path.join(root, "site", "styles.css"), path.join(dist, "styles.css"));
await cp(path.join(root, "site", "preview.js"), path.join(dist, "preview.js"));
await write("data/public-summary.json", JSON.stringify(summary, null, 2) + "\n");

const today = summary.generatedAt.slice(0, 10);
await write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.filter((p) => p.path !== "/404.html").map((p) => `  <url><loc>${SITE}${p.path}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
await write("robots.txt", `User-agent: *\nAllow: /\n\n# AI search crawlers are welcome to index public pages\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);

await write("llms.txt", `# ${BRAND}

> ${BRAND} publishes daily lead lists of pending Texas alcoholic beverage (liquor) license and permit applications, sourced from the official Texas Alcoholic Beverage Commission (TABC) open data. It serves hospitality vendors such as POS and payments providers, alcohol distributors, insurance agents, and equipment dealers who want to reach new bars, restaurants, and stores before they open.

Key facts (as of ${genDate}; source last updated ${srcDate}):
- Pending TABC applications statewide: ${S.total} (${S.primaryApplications} primary, ${S.subordinateApplications} subordinate certificates)
- Filed in the last 30 days: ${S.filedLast30Days}
${METROS.map((m) => `- ${m.label}: ${summary.metros[m.slug].total} pending`).join("\n")}
- Source dataset: ${summary.source.page} (Texas Open Data, mxm5-tdpj)
- Pricing: Single Metro $${cfg.priceMetro}/month; Texas Statewide $${cfg.priceStatewide}/month; card or ACH via Stripe
- Public pages show counts and redacted samples; street address, ZIP, and owner are subscriber-only.

## Pages
${pages.filter((p) => p.path !== "/404.html").map((p) => `- [${p.title}](${SITE}${p.path}): ${p.description}`).join("\n")}

## Data
- [Public redacted summary JSON](${SITE}/data/public-summary.json)
- [Sitemap](${SITE}/sitemap.xml)
`);

await write("og-image.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#14213d"/><rect x="80" y="80" width="90" height="90" rx="20" fill="#d9a441"/><text x="125" y="142" font-family="Georgia,serif" font-size="48" font-weight="700" fill="#14213d" text-anchor="middle">LP</text><text x="190" y="140" font-family="Georgia,serif" font-size="52" fill="#ffffff">${BRAND}</text><text x="80" y="330" font-family="Georgia,serif" font-size="72" fill="#ffffff">Texas pending liquor</text><text x="80" y="415" font-family="Georgia,serif" font-size="72" fill="#ffffff">license leads</text><text x="80" y="520" font-family="Arial,sans-serif" font-size="40" fill="#d9a441">${S.total} pending TABC applications · updated daily</text></svg>`);
await write("favicon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#14213d"/><text x="16" y="22" font-family="Georgia,serif" font-size="14" font-weight="700" fill="#d9a441" text-anchor="middle">LP</text></svg>`);
await write("_headers", `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n\n/data/*\n  Cache-Control: public, max-age=300\n`);

// Guard: dist must not contain paid-only fields or CSV files.
async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(f)));
    else out.push(f);
  }
  return out;
}
for (const f of await walk(dist)) {
  if (f.endsWith(".csv")) throw new Error("CSV found in dist: " + f);
  const txt = await readFile(f, "utf8");
  for (const bad of ['"owner"', '"address"', '"zip"', '"phone"']) if (txt.includes(bad)) throw new Error(`Protected field ${bad} found in ${f}`);
}
console.log(`Built ${pages.length} pages into dist/ (site URL ${SITE})`);

