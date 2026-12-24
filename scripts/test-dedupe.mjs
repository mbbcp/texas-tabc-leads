import assert from "node:assert";
import { dedupeLocations, normalizeAddress, namesSimilar } from "./lib/dedupe.mjs";
assert.equal(normalizeAddress("123 Main St.").base, normalizeAddress("123 MAIN STREET").base);
assert.equal(normalizeAddress("1441 N Zaragoza Rd Suite C15-16").unit, "C1516");
// TX primary + subordinate merge
let r = dedupeLocations([
 {state:"TX",id:"1",name:"The Rail",address:"3101 Joyce Dr",city:"Fort Worth",permitType:"MB",status:"Pending",date:"2026-12-01"},
 {state:"TX",id:"2",name:"The Rail",address:"3101 Joyce Drive",city:"Fort Worth",permitType:"FB",status:"Pending",date:"2026-12-02"},
 {state:"TX",id:"3",name:"The Rail",address:"3101 Joyce Dr",city:"Fort Worth",permitType:"LH",status:"Pending",date:"2026-12-02"},
]);
assert.equal(r.rows.length,1); assert.equal(r.rows[0].permitType,"MB"); assert.match(r.rows[0].alsoPermits,/FB/); assert.equal(r.merged,2);
// different operations same address stay separate
r = dedupeLocations([
 {state:"NY",id:"1",name:"OIJI STK LLC",address:"295 5th Ave",city:"New York",permitType:"340",status:"Pending"},
 {state:"NY",id:"2",name:"Aramark Services Inc",address:"295 5th Avenue",city:"New York",permitType:"346",status:"Pending"},
]);
assert.equal(r.rows.length,2);
// different suites stay separate even if name similar-ish
r = dedupeLocations([
 {state:"TX",id:"1",name:"Mi Bar",address:"1441 N Zaragoza Rd Suite C15",city:"El Paso",permitType:"MB",status:"Pending"},
 {state:"TX",id:"2",name:"Mi Bar",address:"1441 N Zaragoza Rd Ste A16",city:"El Paso",permitType:"MB",status:"Pending"},
]);
assert.equal(r.rows.length,2);
// pending primary beats issued secondary; earliest firstSeen wins
r = dedupeLocations([
 {state:"MO",id:"1",name:"Joe's",address:"1 Main St",city:"Springfield",permitType:"Sunday by Drink",status:"Issued",firstSeen:"2026-12-20",firstSeenSource:"date"},
 {state:"MO",id:"2",name:"Joe's",address:"1 Main Street",city:"Springfield",permitType:"Retail by Drink",status:"Pending",firstSeen:"2026-12-10",firstSeenSource:"date"},
]);
assert.equal(r.rows.length,1); assert.equal(r.rows[0].permitType,"Retail by Drink"); assert.equal(r.rows[0].firstSeen,"2026-12-10");
assert.ok(namesSimilar({name:"Acme LLC"},{dba:"Acme"}));
console.log("test-dedupe OK");
