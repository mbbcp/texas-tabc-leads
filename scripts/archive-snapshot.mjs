#!/usr/bin/env node
// Silent accumulation: copy today's private per-state snapshots into
// private/archive/YYYY-MM-DD/ so lead history is never thrown away.
// This preserves the option of a 6-12 month historical library product
// (and a future portal/analytics premium tier) without changing anything
// customer-facing. private/ is git-ignored.
//
// NOTE: in GitHub Actions the workspace is ephemeral, so the archive only
// persists if CI uploads private/archive/ as an artifact or syncs it to
// durable storage (e.g. Supabase Storage). That persistence step is still
// open; locally this accumulates on disk.
import { cp, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "private", "states");
const stamp = new Date().toISOString().slice(0, 10);
const destDir = path.join(root, "private", "archive", stamp);

if (!existsSync(srcDir)) {
  console.log("archive-snapshot: no private/states yet, nothing to archive");
  process.exit(0);
}
await mkdir(destDir, { recursive: true });
let copied = 0;
for (const f of await readdir(srcDir)) {
  if (!/^[A-Z]{2}\.json$/.test(f)) continue;
  await cp(path.join(srcDir, f), path.join(destDir, f));
  copied++;
}
console.log(`archive-snapshot: copied ${copied} state snapshots to private/archive/${stamp}/`);
