#!/usr/bin/env node
import assert from "node:assert";
import { toLeadRecord, mergeLeadRecord, toEnrichmentRow, recordHash } from "./lib/lead-library-store.mjs";

const r = { id: "123", name: "Test Bar", dba: "", address: "1 Main", city: "Austin", county: "Travis", area: "Travis", permitType: "MB", status: "Pending", date: "2026-12-20", phone: "", zip: "78701" };
const hash = recordHash("TX", "123");
const rec = toLeadRecord("TX", r, { [hash]: ["2026-12-20", "date"] }, "2026-12-24");
assert.equal(rec.record_hash, hash);
assert.equal(rec.first_seen, "2026-12-20");
assert.equal(rec.last_seen, "2026-12-24");
assert.ok(rec.venue_category && rec.status_stage && rec.event_type);
assert.equal(rec.dba, null);

// Same status: history unchanged, earliest first_seen kept.
const same = mergeLeadRecord({ ...rec, first_seen: "2026-12-01" }, rec);
assert.equal(same.first_seen, "2026-12-01");
assert.equal(same.status_history.length, 1);
// Status change appends.
const changed = mergeLeadRecord(rec, { ...rec, status: "Issued", last_seen: "2027-01-15" });
assert.equal(changed.status_history.length, 2);
assert.equal(changed.status_history[1].status, "Issued");

// Enrichment row normalization (flat local shape).
const e = toEnrichmentRow(hash, { state: "TX", bestContact: "Jane Doe", contactRole: "Owner", contactEmail: "jane@example.com", email_verified: true, confidence: "High" });
assert.equal(e.contacts[0].name, "Jane Doe");
assert.equal(e.contacts[0].email_verified, true);
console.log("test-lead-library: OK");
