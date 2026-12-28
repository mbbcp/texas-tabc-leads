import assert from "node:assert";
import { dedupeSubscribers } from "./lib/delivery-dedupe.mjs";
const cov = (s) => ({ kind: "multi", coverage: s.state_code || "TX" });
// Michael's case: old standard TX + newer enriched TX, same email -> one enriched
let out = dedupeSubscribers([
  { id: "old", email: "m@example.com", state_code: "TX", enriched: false, billing_interval: "monthly", welcome_sent_at: "2026-12-23" },
  { id: "new", email: "M@example.com", state_code: "TX", enriched: true, billing_interval: "monthly", welcome_sent_at: "2026-12-24" },
], cov);
assert.equal(out.length, 1); assert.equal(out[0].enriched, true); assert.deepEqual(out[0]._mergedIds.sort(), ["new", "old"]);
// Different coverage stays separate
out = dedupeSubscribers([
  { id: "a", email: "m@example.com", state_code: "TX", enriched: true },
  { id: "b", email: "m@example.com", state_code: "ALL", enriched: false },
], cov);
assert.equal(out.length, 2);
// Annual standard + monthly enriched merges best of both
out = dedupeSubscribers([
  { id: "a", email: "m@example.com", state_code: "TX", enriched: false, billing_interval: "annual", library_access: true, welcome_sent_at: "x" },
  { id: "b", email: "m@example.com", state_code: "TX", enriched: true, billing_interval: "monthly", welcome_sent_at: null },
], cov);
assert.equal(out.length, 1); assert.equal(out[0].enriched, true);
assert.equal(out[0].billing_interval, "annual"); assert.equal(out[0].welcome_sent_at, null);
console.log("test-delivery-dedupe: all pass");
