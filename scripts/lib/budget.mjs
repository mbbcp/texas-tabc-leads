// Estimated project-budget band (planning-grade, deterministic).
// Derived ONLY from venueCategory + eventType + permit keywords — no per-row
// research. Band, never a point estimate: permit type does not reveal sqft,
// seats, keys, chain vs independent, or 2nd-gen vs raw shell, so a point
// estimate would be false precision. Model: 2026-12-28 budget research
// (restaurant $300k-1.05M small / $750k-2.4M full-service, bar $300-500k
// typical, liquor/package $100-400k inventory-led, grocery aisle/existing
// store $25-300k, hotel F&B/PIP scale, caterer lowest, event venue
// $400k-1.8M typical, brewery/taproom $100-750k, private club $450k+).
// Transfer = ownership change: shift one band down (refresh / key money /
// inventory assumed, not a new buildout). Newly issued = same band, basis
// notes the project is likely largely committed.
import { venueCategory, eventType } from "./harmonize.mjs";

export const BUDGET_BANDS = ["<$100k", "$100–300k", "$300–750k", "$750k–$2M", "$2M+"];
export const BUDGET_COLUMNS = [
  ["estProjectBudget", "Est. Project Budget"],
  ["budgetBasis", "Budget Basis"],
  ["budgetConfidence", "Budget Confidence"],
];
export const BUDGET_CAVEAT =
  "Estimated project budget band based on venue/permit type — a planning estimate to help you sort and prioritize, not a disclosed budget. Actual project size varies with square footage, seats, and whether the space is second-generation or raw shell.";

// [bandIndex, basis, confidence] per harmonized venue category.
const CATEGORY_BUDGET = {
  "Restaurant": [2, "Restaurant permit, new project assumed", "High"],
  "Bar / on-premise": [2, "Bar / on-premise permit, new project assumed", "High"],
  "Hotel": [3, "Hotel F&B / renovation permit assumed (not whole-property build)", "Low"],
  "Grocery": [1, "Grocery beer/wine, existing store assumed", "Medium"],
  "Liquor / package store": [1, "Liquor / package store, inventory + fit-out assumed", "High"],
  "Retail (off-premise)": [1, "Retail off-premise fit-out assumed", "Medium"],
  "Producer (brewery/winery/distillery)": [2, "Brewery / winery / distillery project assumed", "Medium"],
  "Caterer / event venue": [0, "Caterer / event permit, commissary-scale assumed", "Low"],
  "Event venue": [2, "Event venue / banquet project assumed", "Medium"],
  "Private club": [3, "Private club project assumed", "Medium"],
  "Distributor / wholesale": [2, "Distributor / wholesale facility assumed", "Low"],
  "Other / unclassified": [1, "Unclassified permit type, category prior assumed", "Low"],
};

// Permit-keyword overrides (checked in order, before the category default).
const KEYWORD_BUDGET = [
  [/nightclub/i, [3, "Nightclub permit, sound/lighting buildout assumed", "High"]],
  [/banquet|event venue|wedding|theater/i, [2, "Banquet / event venue project assumed", "Medium"]],
  [/brewpub|brewery|taproom/i, [2, "Brewery / taproom project assumed", "Medium"]],
  [/winery|winegrower|distill/i, [2, "Winery / distillery project assumed", "Medium"]],
  [/motel/i, [2, "Motel F&B / renovation permit assumed", "Low"]],
  [/hotel|lodging/i, [3, "Hotel F&B / renovation permit assumed (not whole-property build)", "Low"]],
  [/supermarket/i, [2, "Supermarket beer/wine project assumed", "Medium"]],
  [/grocery/i, [1, "Grocery beer/wine, existing store assumed", "Medium"]],
  [/package store|liquor store|wine[- ]only package|off-sale general/i, [1, "Liquor / package store, inventory + fit-out assumed", "High"]],
  [/cater|mobile bar/i, [0, "Caterer permit, commissary-scale assumed", "Low"]],
  [/convenience/i, [1, "Convenience retail fit-out assumed", "Medium"]],
  [/snack bar|takeout|cafe|fast[- ]casual/i, [1, "Small-format restaurant permit assumed", "Medium"]],
];

/**
 * @param {object} input
 * @param {string} input.category harmonized venueCategory
 * @param {string} input.event harmonized eventType
 *   (new_application | newly_issued | transfer | closed)
 * @param {string} [input.permitText] decoded permit name + raw permit type
 * @param {string} [input.statusText] raw status (catches transfers that an
 *   issued-feed labels newly_issued, e.g. NJ new-operator transfers)
 * @returns {{estProjectBudget:string, budgetBasis:string, budgetConfidence:string}}
 */
export function budgetEstimate({ category, event, permitText = "", statusText = "" } = {}) {
  const kw = KEYWORD_BUDGET.find(([re]) => re.test(permitText));
  let [band, basis, confidence] = kw ? kw[1] : (CATEGORY_BUDGET[category] || CATEGORY_BUDGET["Other / unclassified"]);
  const isTransfer = event === "transfer" || /transfer|new operator|assumption/i.test(statusText);
  if (isTransfer) {
    band = Math.max(0, band - 1); // refresh / key money, not a new buildout
    basis = "Transfer — refresh / key money assumed; " + basis.charAt(0).toLowerCase() + basis.slice(1);
    if (confidence === "High") confidence = "Medium";
  } else if (event === "newly_issued") {
    basis += "; newly issued, project likely largely committed";
  } else if (event === "new_application") {
    basis += "; new application";
  }
  return {
    estProjectBudget: BUDGET_BANDS[band],
    budgetBasis: basis,
    budgetConfidence: confidence,
  };
}

// Convenience for rows that only carry raw permit type + status (public
// samples, site preview): derive category/event the same way delivery does.
export function budgetForPermit({ permitName = "", permitType = "", status = "", feedKind = "" } = {}) {
  return budgetEstimate({
    category: venueCategory(permitName, permitType),
    event: eventType(status, feedKind),
    permitText: `${permitName} ${permitType}`,
    statusText: status,
  });
}
