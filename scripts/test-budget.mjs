import assert from "node:assert";
import { budgetEstimate, budgetForPermit, BUDGET_BANDS } from "./lib/budget.mjs";

const b = (category, event = "new_application", permitText = "", statusText = "") =>
  budgetEstimate({ category, event, permitText, statusText });

// Category defaults (new application)
assert.equal(b("Restaurant").estProjectBudget, "$300–750k");
assert.equal(b("Restaurant").budgetConfidence, "High");
assert.equal(b("Bar / on-premise").estProjectBudget, "$300–750k");
assert.equal(b("Liquor / package store").estProjectBudget, "$100–300k");
assert.equal(b("Liquor / package store").budgetConfidence, "High");
assert.equal(b("Grocery").estProjectBudget, "$100–300k");
assert.equal(b("Grocery").budgetConfidence, "Medium");
assert.match(b("Grocery").budgetBasis, /existing store assumed/);
assert.equal(b("Retail (off-premise)").estProjectBudget, "$100–300k");
assert.equal(b("Producer (brewery/winery/distillery)").estProjectBudget, "$300–750k");
assert.equal(b("Hotel").estProjectBudget, "$750k–$2M");
assert.equal(b("Hotel").budgetConfidence, "Low");
assert.match(b("Hotel").budgetBasis, /Hotel F&B/);
assert.equal(b("Caterer / event venue").estProjectBudget, "<$100k");
assert.equal(b("Caterer / event venue").budgetConfidence, "Low");
assert.equal(b("Event venue").estProjectBudget, "$300–750k");
assert.equal(b("Private club").estProjectBudget, "$750k–$2M");
assert.equal(b("Other / unclassified").budgetConfidence, "Low");
assert.ok(BUDGET_BANDS.includes(b("Other / unclassified").estProjectBudget)); // band, never blank
assert.ok(BUDGET_BANDS.includes(b("Nonsense category").estProjectBudget));

// Keyword overrides beat category defaults
assert.equal(b("Bar / on-premise", "new_application", "Nightclub license").estProjectBudget, "$750k–$2M");
assert.equal(b("Caterer / event venue", "new_application", "Banquet permit").estProjectBudget, "$300–750k");
assert.equal(b("Other / unclassified", "new_application", "Brewery taproom").estProjectBudget, "$300–750k");
assert.equal(b("Hotel", "new_application", "Motel license").estProjectBudget, "$300–750k");
assert.equal(b("Grocery", "new_application", "Supermarket beer/wine").estProjectBudget, "$300–750k");
assert.equal(b("Restaurant", "new_application", "Snack bar").estProjectBudget, "$100–300k");

// Transfer shifts one band down, floors at <$100k, basis + confidence adjust
const tr = b("Restaurant", "transfer");
assert.equal(tr.estProjectBudget, "$100–300k");
assert.match(tr.budgetBasis, /^Transfer — refresh \/ key money assumed/);
assert.equal(tr.budgetConfidence, "Medium");
assert.equal(b("Caterer / event venue", "transfer").estProjectBudget, "<$100k");
assert.equal(b("Hotel", "transfer").estProjectBudget, "$300–750k");
// Transfer hiding in an issued feed (NJ new-operator) still shifts down
assert.equal(b("Restaurant", "newly_issued", "", "Recently issued — new operator").estProjectBudget, "$100–300k");
assert.equal(b("Bar / on-premise", "newly_issued", "", "Transfer Pending").estProjectBudget, "$100–300k");

// Newly issued: same band, basis notes committed project
const ni = b("Restaurant", "newly_issued");
assert.equal(ni.estProjectBudget, "$300–750k");
assert.match(ni.budgetBasis, /largely committed/);

// budgetForPermit derives category/event like delivery (sample/preview rows)
assert.equal(budgetForPermit({ permitName: "Mixed Beverages Restaurant", permitType: "RM", status: "Pending", feedKind: "pending" }).estProjectBudget, "$300–750k");
assert.equal(budgetForPermit({ permitName: "Wine-Only Package Store Permit", permitType: "Q", status: "Received", feedKind: "pending" }).estProjectBudget, "$100–300k");
assert.equal(budgetForPermit({ permitName: "Beer & Wine Dealer - Grocery Store", status: "Pending Application", feedKind: "pending" }).estProjectBudget, "$100–300k");
assert.equal(budgetForPermit({ permitName: "Hotel & Restaurant (city)", status: "Recently approved (issued)", feedKind: "newly-issued" }).budgetConfidence, "Low");
assert.equal(budgetForPermit({ permitName: "Banquet", status: "Pending", feedKind: "pending" }).estProjectBudget, "$300–750k");
assert.equal(budgetForPermit({ permitName: "Caterer - Retail by Drink", status: "Active", feedKind: "newly-issued" }).estProjectBudget, "<$100k");

console.log("budget tests pass");
