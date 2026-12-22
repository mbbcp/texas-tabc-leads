#!/usr/bin/env node
// Pulls live pending TABC applications from Texas Open Data and writes the
// REDACTED public summary used by the static site: data/public-summary.json
// (copied into dist/ by scripts/build.mjs). Never writes full records.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPendingApplications, fetchSourceUpdatedAt, buildPublicSummary } from "./lib/tabc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const [rows, updatedAt] = await Promise.all([fetchPendingApplications(), fetchSourceUpdatedAt()]);
const summary = buildPublicSummary(rows, updatedAt);

// Safety check: the public file must never contain owner or street address fields.
const json = JSON.stringify(summary, null, 2);
for (const forbidden of ['"owner"', '"address"', '"zip"', '"phone"', '"application_id"']) {
  if (json.includes(forbidden)) throw new Error(`Public summary contains protected field ${forbidden}`);
}

await mkdir(path.join(root, "data"), { recursive: true });
await writeFile(path.join(root, "data", "public-summary.json"), json + "\n");

const s = summary.statewide;
console.log(`TABC pending applications: ${s.total} statewide (${s.primaryApplications} primary, ${s.subordinateApplications} subordinate); source updated ${updatedAt}`);
for (const c of summary.trackedCounties) console.log(`  ${c.county}: ${c.total}`);
