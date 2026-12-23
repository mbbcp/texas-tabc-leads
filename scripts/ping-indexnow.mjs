#!/usr/bin/env node
// IndexNow ping: submits every URL in the live sitemap.xml (or dist/sitemap.xml with --local)
// to https://api.indexnow.org/IndexNow so Bing, and the AI search engines that use its index
// (e.g. ChatGPT Search, Copilot), can pick up new and updated pages quickly.
// Usage: node scripts/ping-indexnow.mjs [--local] [--dry-run] [--site https://liquorpermitleads.com]
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const siteArg = args.indexOf("--site");
const SITE = (siteArg >= 0 ? args[siteArg + 1] : "https://liquorpermitleads.com").replace(/\/$/, "");
const host = new URL(SITE).host;
const key = (await readFile(path.join(root, "site", "indexnow-key.txt"), "utf8")).trim();
if (!/^[a-f0-9]{8,128}$/.test(key)) { console.error("Invalid IndexNow key in site/indexnow-key.txt"); process.exit(1); }
const keyLocation = SITE + "/" + key + ".txt";

let sitemap;
if (args.includes("--local")) sitemap = await readFile(path.join(root, "dist", "sitemap.xml"), "utf8");
else {
  const r = await fetch(SITE + "/sitemap.xml", { headers: { "user-agent": "liquorpermitleads-indexnow/1.0" } });
  if (!r.ok) { console.error("Could not fetch sitemap: HTTP " + r.status); process.exit(1); }
  sitemap = await r.text();
}
const urlList = [...new Set([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1].trim()))].filter((u) => { try { return new URL(u).host === host; } catch { return false; } });
if (!urlList.length) { console.error("No URLs found in sitemap"); process.exit(1); }

// Confirm the key file is live before submitting (IndexNow verifies ownership via keyLocation).
if (!args.includes("--local")) {
  const k = await fetch(keyLocation);
  const body = (await k.text()).trim();
  console.log("Key file " + keyLocation + ": HTTP " + k.status + (body === key ? " (key matches)" : " (key mismatch: " + body.slice(0, 40) + ")"));
  if (!k.ok || body !== key) process.exit(1);
}

const payload = { host, key, keyLocation, urlList };
console.log("Submitting " + urlList.length + " URLs for " + host + " to https://api.indexnow.org/IndexNow");
if (args.includes("--dry-run")) { console.log(JSON.stringify(payload, null, 2)); process.exit(0); }
const res = await fetch("https://api.indexnow.org/IndexNow", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify(payload),
});
const text = (await res.text()).trim();
console.log("IndexNow response: HTTP " + res.status + " " + res.statusText + (text ? " - " + text.slice(0, 300) : ""));
process.exit(res.status === 200 || res.status === 202 ? 0 : 1);
