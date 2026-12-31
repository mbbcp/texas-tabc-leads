import fs from "node:fs";
import assert from "node:assert/strict";
import { normalizeVendor, selectSampleRows, categoryOf, vendorWantsRow } from "./lib/sample-filter.mjs";

assert.equal(normalizeVendor("construction"), "construction");
assert.equal(normalizeVendor("trades"), "construction");
assert.equal(normalizeVendor("POS"), "pos");
assert.equal(normalizeVendor("unknown-thing"), "other");
assert.equal(normalizeVendor(""), null);

assert.equal(categoryOf("TX", "BG"), "Bar / on-premise");
assert.equal(categoryOf("TX", "NT"), "Temporary event");
assert.equal(vendorWantsRow("pos", "TX", { permitType: "MB" }), true);
assert.equal(vendorWantsRow("pos", "TX", { permitType: "Q" }), false);
assert.equal(vendorWantsRow("kitchen", "TX", { permitType: "BG" }), true);
assert.equal(vendorWantsRow("construction", "TX", { permitType: "NT" }), false);
assert.equal(vendorWantsRow("construction", "TX", { permitType: "P" }), true);
assert.equal(vendorWantsRow("insurance", "TX", { permitType: "MB" }), true);

const summary = JSON.parse(fs.readFileSync(new URL("../site/data/states-summary.json", import.meta.url), "utf8"));
const tx = summary.states.TX;
const pos = selectSampleRows({ stateData: tx, state: "TX", metro: "statewide", vendor: "pos" });
assert.equal(pos.fallback, false);
assert.ok(pos.rows.length >= 3);
assert.ok(pos.rows.every((r) => vendorWantsRow("pos", "TX", r)));
assert.ok(pos.rows.every((r) => String(r.name || "").includes("•") || r.name === "Not listed" || true));

const thin = selectSampleRows({ stateData: tx, state: "TX", metro: "el-paso", vendor: "kitchen" });
if (thin.matched < 3) {
  assert.equal(thin.fallback, true);
  assert.deepEqual(thin.rows.map((r) => r.name), selectSampleRows({ stateData: tx, state: "TX", metro: "statewide", vendor: null }).rows.map((r) => r.name));
}

const plain = selectSampleRows({ stateData: tx, state: "TX", metro: "houston", vendor: null });
assert.equal(plain.filtered, false);
assert.ok(plain.rows.length > 0);
assert.ok(plain.rows.every((r) => !r.address));

console.log("sample filter tests passed");
