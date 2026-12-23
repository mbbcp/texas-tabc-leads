export declare const LOOKUP_COLUMNS: [string, string][];
export declare const ENTITY_REGISTRY: Record<string, { strategy: string; domain?: string; url?: (e: string) => string }>;
export declare function displayName(state: string, r: Record<string, unknown>): string;
export declare function entityName(state: string, r: Record<string, unknown>): string;
export declare function entityLookupUrl(state: string, entity: string): string;
export declare function lookupUrls(
  state: string,
  r: { name?: unknown; dba?: unknown; address?: unknown; city?: unknown; zip?: unknown; state?: unknown },
  opts?: { redacted?: boolean },
): { google_search_url: string; google_maps_url: string; entity_lookup_url: string };
