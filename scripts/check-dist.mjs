#!/usr/bin/env node
// Verifies dist/: required pages/files exist (home, state directory, state hubs,
// all metro pages, free-sample hub, legacy Texas routes), internal links resolve,
// JSON-LD parses, titles/descriptions are unique, lead forms are present, and no
// paid-only data or CSV is present.
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STATES } from "./lib/states-meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const required = ["index.html", "states/index.html", "free-sample/index.html", "pricing/index.html", "account/index.html", "thank-you/index.html", "methodology/index.html",
  "sitemap.xml", "robots.txt", "llms.txt", "llms-full.txt", "how-to-find-new-restaurants-before-they-open/index.html", "for-pos-sales/index.html", "for-commercial-insurance/index.html", "for-liquor-distributors/index.html", "data/public-summary.json", "data/states-summary.json", "styles.css", "preview.js", "lead-form.js", "account.js", "nav.js", "_redirects"];
const statePages = STATES.map((s) => "states/" + s.slug + "/index.html");
const metroPages = STATES.flatMap((s) => s.metros.map((m) => "states/" + s.slug + "/" + m.slug + "/index.html"));
required.push(...statePages, ...metroPages);
const errors = [];
for (const f of required) {
  try { await stat(path.join(dist, f)); } catch { errors.push("missing " + f); }
}
async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(f))); else out.push(f);
  }
  return out;
}
const files = await walk(dist);
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const titles = new Map(), descs = new Map();
let links = 0;
const legacy = new Set([]);
for (const f of files) {
  if (f.endsWith(".csv")) errors.push("CSV in dist: " + f);
  if (!f.endsWith(".html")) continue;
  const html = await readFile(f, "utf8");
  const rel = path.relative(dist, f);
  const t = html.match(/<title>(.*?)<\/title>/)?.[1];
  const d = html.match(/<meta name="description" content="(.*?)">/)?.[1];
  if (!t) errors.push(rel + ": no title");
  if (!d) errors.push(rel + ": no description");
  if (t) { if (titles.has(t)) errors.push("duplicate title: " + t); titles.set(t, rel); }
  if (d) { if (descs.has(d)) errors.push("duplicate description in " + rel); descs.set(d, rel); }
  if (!/property="og:title"/.test(html)) errors.push(rel + ": missing OpenGraph");
  if (/lonestar|lone star pour/i.test(html)) errors.push(rel + ": legacy LoneStarPour branding");
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch (e) { errors.push(rel + ": invalid JSON-LD " + e.message); }
  }
  if (rel !== "404.html" && rel !== "account/index.html" && rel !== "thank-you/index.html" && !legacy.has(rel)) {
    for (const type of ["FAQPage"]) if (!html.includes('"@type":"' + type + '"')) errors.push(rel + ": missing " + type + " schema");
    if (rel !== "pricing/index.html" && rel !== "methodology/index.html" && !html.includes('"@type":"Product"')) errors.push(rel + ": missing Product schema");
    if ((statePages.includes(rel) || metroPages.includes(rel)) && !html.includes('"@type":"BreadcrumbList"')) errors.push(rel + ": missing BreadcrumbList schema");
    if ((statePages.includes(rel) || metroPages.includes(rel) || rel === "free-sample/index.html") && !html.includes("data-sample-form")) errors.push(rel + ": missing lead magnet form");
  }
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    let l = m[1];
    if (/^(https?:|mailto:|tel:|data:)/.test(l)) continue;
    if (/^\/api\/sample-csv\?state=(ALL|[A-Z]{2})(&enriched=1)?$/.test(l)) { links++; continue; } // Pages Function download
    links++;
    const [p, hash] = l.split("#");
    let target;
    if (!p) target = f;
    else {
      const clean = p.split("?")[0];
      target = clean.startsWith("/") ? path.join(dist, clean) : path.resolve(path.dirname(f), clean);
      if (clean.endsWith("/")) target = path.join(target, "index.html");
    }
    if (!(await exists(target))) { errors.push(rel + ": broken link " + l); continue; }
    if (hash && target.endsWith(".html")) {
      const th = await readFile(target, "utf8");
      if (!th.includes('id="' + hash + '"')) errors.push(rel + ": missing anchor #" + hash + " in " + l);
    }
  }
}
// Sitemap URLs resolve and cover every indexable page
const sm = await readFile(path.join(dist, "sitemap.xml"), "utf8");
const smPaths = new Set();
for (const m of sm.matchAll(/<loc>(.*?)<\/loc>/g)) {
  const u = new URL(m[1]).pathname;
  smPaths.add(u);
  const target = path.join(dist, u.endsWith("/") ? u + "index.html" : u);
  if (!(await exists(target))) errors.push("sitemap: " + u + " not found");
}
for (const rel of [...statePages, ...metroPages, "free-sample/index.html", "states/index.html"]) {
  const u = "/" + rel.replace(/index\.html$/, "");
  if (!smPaths.has(u)) errors.push("sitemap missing " + u);
}
// Newly-issued states must never be described as pending in their own pages' titles
for (const s of STATES.filter((x) => x.feedKind === "newly-issued")) {
  for (const rel of ["states/" + s.slug + "/index.html", ...s.metros.map((m) => "states/" + s.slug + "/" + m.slug + "/index.html")]) {
    const html = await readFile(path.join(dist, rel), "utf8").catch(() => "");
    const t = html.match(/<title>(.*?)<\/title>/)?.[1] || "";
    if (/pending/i.test(t)) errors.push(rel + ": newly-issued state titled as pending");
    if (!/newly issued/i.test(html)) errors.push(rel + ": missing newly issued label");
  }
}
// Protected fields in public data
for (const pf of ["data/public-summary.json", "data/states-summary.json"]) {
  const pub = await readFile(path.join(dist, pf), "utf8").catch(() => "");
  for (const bad of ['"owner"', '"address"', '"zip"', '"phone"', '"application_id"', '"dba"', '"licensee"', '"legalname"', '"id"']) if (pub.includes(bad)) errors.push(pf + " contains " + bad);
}
// No leaked street addresses or phone numbers in public HTML/JSON:
// compare against full private rows when they exist locally (private/ is git-ignored).
const privDir = path.join(root, "private", "states");
let leakChecked = 0;
if (await exists(privDir)) {
  const secrets = new Set();
  for (const st of STATES) {
    try {
      const p = JSON.parse(await readFile(path.join(privDir, st.code + ".json"), "utf8"));
      for (const r of p.rows) {
        const a = String(r.address || "").trim();
        if (a.length >= 10 && /^\d/.test(a)) secrets.add(a.toLowerCase());
        const ph = String(r.phone || "").replace(/\D/g, "");
        if (ph.length === 10) secrets.add(ph);
      }
    } catch {}
  }
  for (const f of files) {
    if (!/\.(html|json|txt|xml)$/.test(f)) continue;
    const txt = (await readFile(f, "utf8")).toLowerCase();
    const digits = txt.replace(/[^\d]/g, " ");
    for (const s of secrets) {
      leakChecked++;
      if (/^\d+$/.test(s)) { if (new RegExp("(^|\\D)" + s + "(\\D|$)").test(txt)) { errors.push(path.relative(dist, f) + ": leaked phone number"); break; } }
      else if (txt.includes(s)) { errors.push(path.relative(dist, f) + ": leaked street address '" + s + "'"); break; }
    }
  }
}

// No outbound links or URLs to raw government data portals anywhere in dist
const PORTAL = /\.gov\b|data\.texas\.gov|data\.ny\.gov|abc\.ca\.gov|plcbplus|myfloridalicense|blob\.core\.windows\.net|data\.ct\.gov|data\.colorado\.gov|data\.mo\.gov|licensinginfo\.lcb|datavizpublic|salicenseeexport|isBasedOn/i;
let portalHits = 0;
for (const f of files) {
  if (!/\.(html|json|txt|xml|js|svg)$/.test(f)) continue;
  const txt = await readFile(f, "utf8");
  const m = txt.match(PORTAL);
  if (m) { portalHits++; errors.push(path.relative(dist, f) + ": government portal reference '" + m[0] + "'"); }
  for (const a of txt.matchAll(/<a\s[^>]*href="(https?:\/\/[^"]+)"/g)) {
    if (!/^https:\/\/(texas-tabc-leads\.pages\.dev|buy\.stripe\.com|billing\.stripe\.com|liquorpermitleads\.com)/.test(a[1])) errors.push(path.relative(dist, f) + ": unexpected outbound link " + a[1]);
  }
}

// SEO / AI-search launch checks: guide pages in sitemap + linked from home, robots allows named crawlers, IndexNow key file
const guidePages = ["how-to-find-new-restaurants-before-they-open", "for-pos-sales", "for-commercial-insurance", "for-liquor-distributors"];
const home = await readFile(path.join(dist, "index.html"), "utf8").catch(() => "");
for (const g of guidePages) {
  if (!smPaths.has("/" + g + "/")) errors.push("sitemap missing /" + g + "/");
  if (!home.includes('href="/' + g + '/"')) errors.push("homepage does not link /" + g + "/");
  const html = await readFile(path.join(dist, g, "index.html"), "utf8").catch(() => "");
  if (!/"@type":"(Article|WebPage)"/.test(html)) errors.push(g + ": missing Article/WebPage schema");
  if (!html.includes('href="/free-sample/"') || !html.includes('href="/pricing/"')) errors.push(g + ": missing free-sample/pricing CTA");
}
const robots = await readFile(path.join(dist, "robots.txt"), "utf8").catch(() => "");
for (const bot of ["Googlebot", "Bingbot", "OAI-SearchBot", "GPTBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended"]) {
  if (!new RegExp("^User-agent: " + bot + "$", "m").test(robots)) errors.push("robots.txt missing " + bot);
}
if (!robots.includes("Sitemap: https://liquorpermitleads.com/sitemap.xml")) errors.push("robots.txt missing Sitemap line");
try {
  const key = (await readFile(path.join(root, "site", "indexnow-key.txt"), "utf8")).trim();
  const kf = (await readFile(path.join(dist, key + ".txt"), "utf8")).trim();
  if (kf !== key) errors.push("IndexNow key file content mismatch");
} catch { errors.push("IndexNow key file missing"); }
for (const rel of ["index.html", "pricing/index.html", "free-sample/index.html", "methodology/index.html"]) {
  const html = await readFile(path.join(dist, rel), "utf8").catch(() => "");
  if (!html.includes("Est. Project Budget")) errors.push(rel + ": missing Est. Project Budget column copy");
  if (!html.includes("not a disclosed budget")) errors.push(rel + ": missing budget caveat");
}
for (const f of ["llms.txt", "llms-full.txt"]) {
  const t = await readFile(path.join(dist, f), "utf8").catch(() => "");
  for (const need of ["google_search_url", "google_maps_url", "entity_lookup_url", "Est. Project Budget", "not a disclosed budget", "$9.99", "$99.50", "$19.99", "$199", "TX", "MO"]) if (!t.includes(need)) errors.push(f + " missing " + need);
}


// Copy and template regressions
for (const f of files) {
  if (!/\.(html|txt)$/.test(f)) continue;
  const txt = await readFile(f, "utf8");
  const rel = path.relative(dist, f);
  for (const bad of ["BUDGET_CAVEAT", "PENDING_STATE_COUNT", "STATE_COUNT", "countys", "countycounties", "1 metro pages", "Refreshed daily (about 8:15 a.m. Eastern). Refreshed daily."]) {
    if (txt.includes(bad)) errors.push(rel + ": bad copy '" + bad + "'");
  }
  if (/delivered by email daily|Delivered by email daily|daily lead file/i.test(txt)) errors.push(rel + ": delivery copy still says daily for every plan");
}

// Source mentions and methodology visibility
if (smPaths.has("/methodology/")) errors.push("methodology: still in sitemap");
const methodologyHtml = await readFile(path.join(dist, "methodology/index.html"), "utf8").catch(() => "");
if (!/<meta name="robots" content="noindex/.test(methodologyHtml)) errors.push("methodology: missing noindex");
if (/Filtering notes/.test(methodologyHtml)) errors.push("methodology: filtering notes are published");
const methodologyRedirects = await readFile(path.join(dist, "_redirects"), "utf8").catch(() => "");
if (/^\/methodology\b/m.test(methodologyRedirects)) errors.push("methodology: page must remain live without a redirect");
const escapeRe = (v) => v.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const sourceNames = [...new Set(STATES.flatMap((st) => [st.agency, st.agencyShort, st.acronym, st.sourceName]).filter(Boolean))];
const sourcePattern = new RegExp("(?:^|[^A-Za-z0-9])(" + sourceNames.map(escapeRe).join("|") + "|TABC|NYSLA|government-verified|public records?)(?=$|[^A-Za-z0-9])", "i");
for (const file of files) {
  if (!/\.(html|json|txt|xml|js|svg)$/.test(file)) continue;
  const txt = await readFile(file, "utf8");
  const rel = path.relative(dist, file);
  const match = txt.match(sourcePattern);
  if (match) errors.push(rel + ": published source reference '" + match[1] + "'");
  if (file.endsWith(".html")) {
    for (const nav of txt.matchAll(/<(header|footer)\b[\s\S]*?<\/\1>/g)) {
      if (nav[0].includes('href="/methodology/"')) errors.push(rel + ": methodology linked in navigation");
    }
  }
}

// Every sample form delivers a statewide sample; metro is only a hidden sorting origin.
for (const f of files) {
  if (!f.endsWith(".html")) continue;
  const rel = path.relative(dist, f);
  const html = await readFile(f, "utf8");
  for (const form of html.matchAll(/<form\b[^>]*data-sample-form[^>]*>([\s\S]*?)<\/form>/g)) {
    if (/<(?:select|input)\b[^>]*name="(?:metro|county)"[^>]*>/i.test(form[1]) || /Metro \/ county/i.test(form[1])) errors.push(rel + ": sample form still has a metro/county selector");
    if (rel === "free-sample/index.html" && /type="password"/i.test(form[0])) errors.push(rel + ": free sample must not require login");
  }
  if (/Sample Local List|Email me the [^<]+ sample|local sample only/i.test(html)) errors.push(rel + ": outdated metro-only sample copy");
}
for (const st of STATES) {
  for (const m of st.metros) {
    const rel = "states/" + st.slug + "/" + m.slug + "/index.html";
    const html = await readFile(path.join(dist, rel), "utf8");
    if (!html.includes('<input type="hidden" name="origin" value="' + m.slug + '" data-state="' + st.code + '"')) errors.push(rel + ": missing hidden sample origin");
  }
}

// Every built page includes one Cloudflare Web Analytics beacon and the first-party source script on normal pages.
const analyticsCfg = JSON.parse(await readFile(path.join(root, "site", "config.json"), "utf8"));
for (const f of files.filter((x) => x.endsWith(".html"))) {
  const html = await readFile(f, "utf8");
  const rel = path.relative(dist, f);
  const beacons = (html.match(/static\.cloudflareinsights\.com\/beacon\.min\.js/g) || []).length;
  if (beacons !== 1 || !html.includes(analyticsCfg.cloudflareWebAnalyticsToken)) errors.push(rel + ": expected one Cloudflare Web Analytics beacon");
  if (/googletagmanager\.com|google-analytics\.com/.test(html)) errors.push(rel + ": unexpected Google Analytics");
  if (!html.includes('http-equiv="refresh"') && !html.includes('src="/lead-form.js')) errors.push(rel + ": missing source tracking script");
}

if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log("dist OK: " + required.length + " required files present (" + statePages.length + " state hubs, " + metroPages.length + " metro pages), " + titles.size + " HTML pages with unique titles, " + links + " internal links checked, no protected data, " + portalHits + " government portal references.");
