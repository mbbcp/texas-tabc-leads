#!/usr/bin/env node
// PRIVATE: generates the full, unredacted subscriber CSV directly from the live
// TABC feed. Run only inside GitHub Actions or server-side delivery. Output goes
// to private/ which is git-ignored and is never copied into dist/.
//
// Usage: node scripts/export-paid-csv.mjs [--metro houston|dallas|austin|san-antonio|fort-worth|statewide|<county>] [--out path]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPendingApplications, toPaidCsv, METROS } from "./lib/tabc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const metro = getArg("--metro") || "statewide";
const stamp = new Date().toISOString().slice(0, 10);
const out = getArg("--out") || path.join(root, "private", `liquor-permit-leads-${metro}-${stamp}.csv`);

if (path.resolve(out).startsWith(path.join(root, "dist"))) {
  throw new Error("Refusing to write the paid CSV into dist/.");
}

const rows = await fetchPendingApplications();
const { csv, count } = toPaidCsv(rows, { county: metro });
await mkdir(path.dirname(path.resolve(out)), { recursive: true });
await writeFile(out, csv);
console.log(`Wrote ${count} rows for ${metro} -> ${out}`);
if (args.includes("--all")) {
  for (const m of METROS) {
    const r = toPaidCsv(rows, { county: m.slug });
    const p = path.join(root, "private", `liquor-permit-leads-${m.slug}-${stamp}.csv`);
    await writeFile(p, r.csv);
    console.log(`Wrote ${r.count} rows for ${m.slug} -> ${p}`);
  }
}
