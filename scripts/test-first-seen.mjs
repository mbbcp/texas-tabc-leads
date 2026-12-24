// Fixture tests for first-seen merge logic (no network).
import assert from "node:assert";
import { mergeEntry, mergeRemote } from "./lib/first-seen-store.mjs";

assert.deepEqual(mergeEntry(null, ["2026-01-01","date"]), ["2026-01-01","date"]);
assert.deepEqual(mergeEntry(["2026-12-23","backfill"], ["2026-11-01","date"]), ["2026-11-01","date"]); // upgrade
assert.deepEqual(mergeEntry(["2026-11-01","date"], ["2026-12-23","backfill"]), ["2026-11-01","date"]);
assert.deepEqual(mergeEntry(["2026-12-24","observed"], ["2026-12-23","backfill"]), ["2026-12-24","observed"]);
assert.deepEqual(mergeEntry(["2026-12-20","observed"], ["2026-12-24","observed"]), ["2026-12-20","observed"]); // earliest
assert.deepEqual(mergeEntry(["2026-12-24","observed"], ["2026-12-20","date"]), ["2026-12-20","date"]);

const seen = { a: ["2026-12-23","backfill"], b: ["2026-11-01","date"] };
const st = {};
const changed = mergeRemote(seen, st, [
  { record_hash: "a", state: "CA", first_seen: "2026-12-23", source: "backfill" },
  { record_hash: "b", state: "TX", first_seen: "2026-12-23", source: "backfill" },
  { record_hash: "c", state: "NY", first_seen: "2026-12-24", source: "observed" },
]);
assert.deepEqual(seen.a, ["2026-12-23","backfill"]);
assert.deepEqual(seen.b, ["2026-11-01","date"]); // local date wins
assert.deepEqual(changed, ["b"]); // push local winner back
assert.deepEqual(seen.c, ["2026-12-24","observed"]);
assert.equal(st.c, "NY");
console.log("test-first-seen: all assertions passed");
