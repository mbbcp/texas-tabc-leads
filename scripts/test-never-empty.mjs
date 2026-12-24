#!/usr/bin/env node
// Rolling never-empty monthly file tests (Michael, 2026-12-24).
// Run: node scripts/test-never-empty.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { selectWindowedRows, expectedMonthlyVolume, buildSubscriberCsv } from "./lib/subscriber-csv.mjs";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const day = (n) => new Date(NOW - n * 864e5).toISOString().slice(0, 10);
const mk = (n, fn) => Array.from({ length: n }, (_, i) => ({ id: String(100000 + i), name: "Venue " + i, state: "CA", status: "Pending application", ...fn(i) }));

// CA-like: 5,599 undated records, firstSeen empty (backfill) -> window 0.
const ca = mk(5599, () => ({ date: "", firstSeen: "" }));
let r = selectWindowedRows(ca, { windowDays: 60, seedWindow: true, expectedMonthly: expectedMonthlyVolume(5599, 0), now: NOW });
assert.equal(r.windowCount, 0);
assert.equal(r.seeded, true);
assert.equal(r.rows.length, 933, "CA seed = total/6 (2 months)"); // 5599/6 = 933
// Rolling: a SUBSEQUENT CA monthly file (not the first) seeds too.
r = selectWindowedRows(ca, { windowDays: 60, seedWindow: true, expectedMonthly: expectedMonthlyVolume(5599, 0), now: NOW + 7 * 864e5 });
assert.equal(r.seeded, true);
assert.equal(r.rows.length, 933);
// Seeding off = plain window (legacy alias still honored).
r = selectWindowedRows(ca, { windowDays: 60, seedWindow: false, now: NOW });
assert.equal(r.seeded, false);
assert.equal(r.rows.length, 0);

// TX-like: 775 records, 569 first seen in trailing 30d -> normal, no seed.
const tx = mk(775, (i) => ({ state: "TX", date: day(i < 569 ? i % 30 : 90 + (i % 300)), firstSeen: day(i < 569 ? i % 30 : 90 + (i % 300)) }));
r = selectWindowedRows(tx, { windowDays: 60, seedWindow: true, expectedMonthly: 1138, now: NOW });
assert.equal(r.seeded, false);
assert.equal(r.rows.length, 569);

// TX subsequent file: healthy window stays unseeded.
r = selectWindowedRows(tx, { windowDays: 60, seedWindow: true, expectedMonthly: 1138, now: NOW + 864e5 });
assert.equal(r.seeded, false);
assert.ok(r.rows.length > 500);

// National-like: 17,161 records, 2,115 in window -> normal, no seed.
const nat = mk(17161, (i) => ({ date: day(i < 2115 ? i % 30 : 90), firstSeen: day(i < 2115 ? i % 30 : 90) }));
r = selectWindowedRows(nat, { windowDays: 60, seedWindow: true, expectedMonthly: 4230, now: NOW });
assert.equal(r.seeded, false);
assert.equal(r.rows.length, 2115);

// Implausibly small but non-zero window seeds, most-recent first.
const thin = mk(1000, (i) => ({ date: day(i), firstSeen: i < 3 ? day(i) : "" }));
r = selectWindowedRows(thin, { windowDays: 60, seedWindow: true, expectedMonthly: 200, now: NOW });
assert.equal(r.seeded, true);
assert.equal(r.rows.length, 200);
assert.equal(r.rows[0].date, day(0));

// Small state with a healthy small window (IL-like: 18 of 64) does NOT seed.
const il = mk(64, (i) => ({ date: day(i < 18 ? i : 80), firstSeen: day(i < 18 ? i : 80) }));
r = selectWindowedRows(il, { windowDays: 60, seedWindow: true, expectedMonthly: 36, now: NOW });
assert.equal(r.seeded, false);
assert.equal(r.rows.length, 18);

// Full library (annual / library purchase) is never windowed or seeded,
// incl. WA/MO where library-outside-window = 0: buyer gets the full queue.
r = selectWindowedRows(mk(145, () => ({ date: day(1), firstSeen: day(1) })), { windowDays: null, seedWindow: true, now: NOW });
assert.equal(r.rows.length, 145);
assert.equal(r.seeded, false);

// Integration against local private data when present.
if (existsSync(new URL("../private/states/CA.json", import.meta.url))) {
  const caCsv = await buildSubscriberCsv("CA", { windowDays: 60, seedWindow: true });
  assert.ok(caCsv.count > 0, "CA monthly file must not be empty");
  assert.equal(caCsv.seeded, true);
  console.log(`CA monthly file (any file, rolling): window=${caCsv.windowCount} seeded=${caCsv.count} of ${caCsv.totalCount}`);
  const txCsv = await buildSubscriberCsv("TX", { windowDays: 60, seedWindow: true });
  assert.equal(txCsv.seeded, false);
  console.log(`TX monthly file: ${txCsv.count} rows, seeded=${txCsv.seeded}`);
  const natCsv = await buildSubscriberCsv("ALL", { windowDays: 60, seedWindow: true });
  assert.equal(natCsv.seeded, false);
  console.log(`National monthly file: ${natCsv.count} rows, seeded=${natCsv.seeded}`);
  for (const st of ["WA", "MO"]) {
    const lib = await buildSubscriberCsv(st, { windowDays: null });
    assert.equal(lib.count, lib.totalCount);
    assert.ok(lib.count > 0, st + " library file must not be empty");
    console.log(`${st} library file: ${lib.count} rows (full queue)`);
  }
}
console.log("never-empty tests: all passed");
