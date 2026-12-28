export declare const BUDGET_BANDS: string[];
export declare const BUDGET_COLUMNS: [string, string][];
export declare const BUDGET_CAVEAT: string;
export declare function budgetEstimate(input: {
  category: string;
  event: string;
  permitText?: string;
  statusText?: string;
}): { estProjectBudget: string; budgetBasis: string; budgetConfidence: string };
export declare function budgetForPermit(input: {
  permitName?: string;
  permitType?: string;
  status?: string;
  feedKind?: string;
}): { estProjectBudget: string; budgetBasis: string; budgetConfidence: string };
