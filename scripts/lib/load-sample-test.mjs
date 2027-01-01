// Loads the sample endpoint for offline tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function loadSampleEndpoint() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sample-lead-"));
  const url = (p) => JSON.stringify(pathToFileURL(p).href);
  const attrPath = path.join(tmp, "attribution.mjs");
  fs.writeFileSync(attrPath, stripTypeScriptTypes(fs.readFileSync(path.join(root, "functions/_lib/attribution.ts"), "utf8")));
  const source = stripTypeScriptTypes(fs.readFileSync(path.join(root, "functions/api/sample-lead.ts"), "utf8"))
    .split('"../../scripts/lib/states-meta.mjs"').join(url(path.join(root, "scripts/lib/states-meta.mjs")))
    .split('"../_lib/attribution"').join(url(attrPath));
  const modPath = path.join(tmp, "sample-lead.mjs");
  fs.writeFileSync(modPath, source);
  const mod = await import(pathToFileURL(modPath).href);
  const attr = await import(pathToFileURL(attrPath).href);
  return { ...mod, ...attr, tmp };
}
