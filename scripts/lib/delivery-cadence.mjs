// Delivery cadence (Michael, 2026-12-28): State weekly, National daily,
// never a daily email with no new names. Portal preference overrides.
export function cadenceFor(sub, cov) {
  const pref = String(sub?.delivery_cadence || "").toLowerCase();
  if (pref === "daily" || pref === "weekly") return pref;
  return cov?.plan === "national" || cov?.coverage === "ALL" ? "daily" : "weekly";
}
export function weekdayET(date = new Date()) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(date);
}
/** Decide send/skip for a non-welcome delivery. cohorts may be null (legacy). */
export function shouldSend({ cadence, cohorts, date = new Date(), welcome = false }) {
  if (welcome) return { send: true, reason: "welcome" };
  if (cadence === "weekly") {
    return weekdayET(date) === "Mon"
      ? { send: true, reason: "weekly-monday" }
      : { send: false, reason: "weekly-not-monday" };
  }
  const newToday = cohorts ? Number(cohorts["New Today"] || 0) : null;
  if (newToday === null) return { send: true, reason: "daily-legacy-no-cohorts" };
  return newToday > 0
    ? { send: true, reason: "daily-new-today" }
    : { send: false, reason: "daily-no-new-names" };
}
