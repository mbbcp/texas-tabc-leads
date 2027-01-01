// First-party, session-only attribution submitted with a sample request.
const INTERNAL = new Set(["liquorpermitleads.com", "www.liquorpermitleads.com", "texas-tabc-leads.pages.dev"]);

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return s || null;
}

function ownHost(host: string): boolean {
  return INTERNAL.has(host) || host.endsWith(".texas-tabc-leads.pages.dev");
}

function referrerOf(v: unknown): string | null {
  const s = clean(typeof v === "string" ? v.slice(0, 2000) : v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (ownHost(u.hostname.toLowerCase())) return null;
    return (u.origin + u.pathname).slice(0, 500);
  } catch {
    return null;
  }
}

function landingOf(v: unknown): string | null {
  const s = clean(typeof v === "string" ? v.slice(0, 2000) : v, 2000);
  if (!s || !s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\")) return null;
  return s.split(/[?#]/)[0].slice(0, 300) || null;
}

const domain = (h: string, d: string) => h === d || h.endsWith("." + d);

function fromHost(h: string): string {
  if (["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "bard.google.com", "copilot.microsoft.com", "copilot.com", "copilot.cloud.microsoft"].some((d) => domain(h, d))) return "ai-assistant";
  if (/(^|\.)google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(h)) return "google";
  if (domain(h, "bing.com")) return "bing";
  if (["facebook.com", "fb.com", "fb.me", "fb.watch", "messenger.com"].some((d) => domain(h, d))) return "facebook";
  if (["reddit.com", "redd.it"].some((d) => domain(h, d))) return "reddit";
  return "other-referral";
}

function fromUtm(raw: string): string {
  const s = raw.toLowerCase().trim();
  if (["chatgpt", "chatgpt.com", "openai", "perplexity", "perplexity.ai", "claude", "claude.ai", "gemini", "gemini.google.com", "copilot", "copilot.microsoft.com"].includes(s)) return "ai-assistant";
  if (s === "google" || s === "google.com" || s === "google_ads" || s === "adwords") return "google";
  if (s === "bing" || s === "bing.com") return "bing";
  if (["facebook", "facebook.com", "fb", "meta"].includes(s)) return "facebook";
  if (s === "reddit" || s === "reddit.com") return "reddit";
  if (s === "direct" || s === "(direct)") return "direct";
  return "other-referral";
}

export function classifyChannel(referrer: string | null, utmSource: string | null): string {
  const refChannel = referrer ? fromHost(new URL(referrer).hostname.toLowerCase()) : null;
  // A recognized search or AI source takes precedence; otherwise use an explicit campaign source.
  if (refChannel && refChannel !== "other-referral") return refChannel;
  if (utmSource) {
    const c = fromUtm(utmSource);
    if (c !== "direct" || !refChannel) return c;
  }
  return refChannel || "direct";
}

export type Attribution = {
  referrer: string | null;
  landing_page: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  pages_before: number | null;
  first_seen_at: string | null;
  channel: string | null;
};

export const ATTRIBUTION_FIELDS = ["referrer", "landing_page", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "pages_before", "first_seen_at"] as const;

export function readAttribution(body: Record<string, unknown>): Attribution {
  const present = ATTRIBUTION_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(body, k));
  const referrer = referrerOf(body.referrer);
  const utm_source = clean(body.utm_source, 100);
  let pages_before: number | null = null;
  const p = body.pages_before;
  if ((typeof p === "number" || (typeof p === "string" && /^\d{1,6}$/.test(p.trim()))) && p !== "") {
    const n = Number(p);
    if (Number.isInteger(n) && n >= 0) pages_before = Math.min(n, 10000);
  }
  let first_seen_at: string | null = null;
  const t = typeof body.first_seen_at === "string" ? body.first_seen_at.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(t)) {
    const ms = Date.parse(t);
    const now = Date.now();
    if (Number.isFinite(ms) && ms >= now - 31 * 86400000 && ms <= now + 5 * 60000) first_seen_at = new Date(ms).toISOString();
  }
  return {
    referrer,
    landing_page: landingOf(body.landing_page),
    utm_source,
    utm_medium: clean(body.utm_medium, 100),
    utm_campaign: clean(body.utm_campaign, 150),
    utm_content: clean(body.utm_content, 150),
    utm_term: clean(body.utm_term, 150),
    pages_before,
    first_seen_at,
    channel: present ? classifyChannel(referrer, utm_source) : null,
  };
}

export function attributionLine(a: Attribution): string {
  const parts = ["Channel: " + (a.channel || "not recorded")];
  if (a.referrer) parts.push("Referrer: " + a.referrer);
  if (a.landing_page) parts.push("Landing page: " + a.landing_page);
  const utm = (["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const)
    .filter((k) => a[k]).map((k) => k + "=" + a[k]);
  if (utm.length) parts.push(utm.join(", "));
  if (a.pages_before != null) parts.push("Pages viewed: " + a.pages_before);
  if (a.first_seen_at) parts.push("First seen: " + a.first_seen_at);
  return parts.join(" | ");
}
