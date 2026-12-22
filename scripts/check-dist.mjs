#!/usr/bin/env node
// Verifies dist/: required pages/files exist, internal links resolve, JSON-LD parses,
// titles/descriptions are unique, and no paid-only data or CSV is present.
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const required = ["index.html", "houston/index.html", "dallas/index.html", "austin/index.html", "san-antonio/index.html", "fort-worth/index.html", "texas-statewide/index.html", "pricing/index.html", "methodology/index.html", "sitemap.xml", "robots.txt", "llms.txt", "data/public-summary.json", "styles.css", "preview.js"];
const errors = [];
for (const f of required) {
  try { await stat(path.join(dist, f)); } catch { errors.push(`missing ${f}`); }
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
for (const f of files) {
  if (f.endsWith(".csv")) errors.push(`CSV in dist: ${f}`);
  if (!f.endsWith(".html")) continue;
  const html = await readFile(f, "utf8");
  const rel = path.relative(dist, f);
  const t = html.match(/<title>(.*?)<\/title>/)?.[1];
  const d = html.match(/<meta name="description" content="(.*?)">/)?.[1];
  if (!t) errors.push(`${rel}: no title`);
  if (!d) errors.push(`${rel}: no description`);
  if (t) { if (titles.has(t)) errors.push(`duplicate title: ${t}`); titles.set(t, rel); }
  if (d) { if (descs.has(d)) errors.push(`duplicate description in ${rel}`); descs.set(d, rel); }
  if (!/property="og:title"/.test(html)) errors.push(`${rel}: missing OpenGraph`);
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch (e) { errors.push(`${rel}: invalid JSON-LD ${e.message}`); }
  }
  if (rel !== "404.html") {
    for (const type of ["Dataset", "FAQPage"]) if (rel !== "pricing/index.html" || type !== "Dataset") if (!html.includes(`"@type":"${type}"`)) errors.push(`${rel}: missing ${type} schema`);
    if (!html.includes('"@type":"Product"') && rel !== "methodology/index.html") errors.push(`${rel}: missing Product schema`);
  }
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    let l = m[1];
    if (/^(https?:|mailto:|tel:|data:)/.test(l)) continue;
    links++;
    const [p, hash] = l.split("#");
    let target;
    if (!p) target = f;
    else {
      const clean = p.split("?")[0];
      target = clean.startsWith("/") ? path.join(dist, clean) : path.resolve(path.dirname(f), clean);
      if (clean.endsWith("/")) target = path.join(target, "index.html");
    }
    if (!(await exists(target))) { errors.push(`${rel}: broken link ${l}`); continue; }
    if (hash && target.endsWith(".html")) {
      const th = await readFile(target, "utf8");
      if (!th.includes(`id="${hash}"`)) errors.push(`${rel}: missing anchor #${hash} in ${l}`);
    }
  }
}
// Sitemap URLs resolve
const sm = await readFile(path.join(dist, "sitemap.xml"), "utf8");
for (const m of sm.matchAll(/<loc>(.*?)<\/loc>/g)) {
  const u = new URL(m[1]).pathname;
  const target = path.join(dist, u.endsWith("/") ? u + "index.html" : u);
  if (!(await exists(target))) errors.push(`sitemap: ${u} not found`);
}
// Protected fields
const pub = await readFile(path.join(dist, "data/public-summary.json"), "utf8");
for (const bad of ['"owner"', '"address"', '"zip"', '"phone"', '"application_id"']) if (pub.includes(bad)) errors.push(`public summary contains ${bad}`);

if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`dist OK: ${required.length} required files present, ${titles.size} HTML pages with unique titles, ${links} internal links checked, no protected data.`);

