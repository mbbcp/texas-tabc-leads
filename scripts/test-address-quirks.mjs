import assert from "node:assert";
import { extractZip, normalizeAddressFields, isNonVenueRow, venueCategory } from "./lib/harmonize.mjs";
// PA embedded ZIP+4
assert.equal(extractZip("368 LEWISBERRY RD, NEW CUMBERLAND PA 17070-2311", ""), "17070-2311");
assert.deepEqual(
  (({address, zip}) => ({address, zip}))(normalizeAddressFields({address:"368 LEWISBERRY RD, NEW CUMBERLAND PA 17070-2311", zip:""})),
  {address:"368 LEWISBERRY RD", zip:"17070-2311"});
// existing ZIP untouched; WA/TN no-ZIP stays blank (mailer verify fills)
assert.equal(extractZip("119 lyons st", "06052"), "06052");
assert.equal(extractZip("415 NE 4TH AVE BLDG 1", ""), "");
assert.equal(normalizeAddressFields({address:"108 E Jackson Ave", zip:""}).zip, "");
// CT brand registration non-venue via address marker
assert.equal(isNonVenueRow({address:"LIQUOR BRAND REGISTRATION", permitType:"LBD"}, venueCategory("LBD","LBD")), true);
assert.equal(isNonVenueRow({address:"119 lyons st", permitType:"LIR"}, venueCategory("Restaurant Permit","LIR")), false);
console.log("address-quirks tests pass");
