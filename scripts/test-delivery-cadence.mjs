import assert from "node:assert";
import { cadenceFor, shouldSend } from "./lib/delivery-cadence.mjs";
assert.equal(cadenceFor({}, {plan:"state",coverage:"TX"}), "weekly");
assert.equal(cadenceFor({}, {plan:"national",coverage:"ALL"}), "daily");
assert.equal(cadenceFor({delivery_cadence:"daily"}, {plan:"state"}), "daily");
assert.equal(cadenceFor({delivery_cadence:"weekly"}, {plan:"national"}), "weekly");
// 2026-12-28 is Monday; 2026-12-29 Tuesday (ET, midday UTC)
const mon = new Date("2026-12-28T16:00:00Z"), tue = new Date("2026-12-29T16:00:00Z");
assert.equal(shouldSend({cadence:"weekly",cohorts:{"New Today":0},date:mon}).send, true);
assert.equal(shouldSend({cadence:"weekly",cohorts:{"New Today":5},date:tue}).send, false);
assert.equal(shouldSend({cadence:"daily",cohorts:{"New Today":0},date:tue}).send, false);
assert.equal(shouldSend({cadence:"daily",cohorts:{"New Today":3},date:tue}).send, true);
assert.equal(shouldSend({cadence:"weekly",cohorts:null,date:tue,welcome:true}).send, true);
console.log("delivery cadence tests pass");
