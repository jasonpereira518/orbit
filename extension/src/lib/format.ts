/** Counted in the reader's own days, so last night is a day ago even this morning. Null for no date. */
function daysSince(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const midnight = (time: string | number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(now) - midnight(iso)) / 86_400_000);
  return Number.isNaN(days) ? null : days;
}

/** Human, never ISO — "6 weeks ago" reads like a person, "2026-03-04" doesn't. */
export function relativeTime(iso: string | null): string | null {
  const days = daysSince(iso, Date.now());
  if (days === null) return null;

  if (days < 0) {
    const ahead = Math.abs(days);
    if (ahead === 1) return "tomorrow";
    if (ahead < 14) return `in ${ahead} days`;
    if (ahead < 60) return `in ${Math.round(ahead / 7)} weeks`;
    return `in ${Math.round(ahead / 30)} months`;
  }
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return "over a year ago";
}

/** `relativeTime`, short enough for a narrow column: "5 mo", "3 wk", "2 d". */
export function shortAgo(iso: string | null, now = Date.now()): string | null {
  const days = daysSince(iso, now);
  if (days === null) return null;
  if (days <= 0) return "today";
  if (days < 14) return `${days} d`;
  if (days < 60) return `${Math.round(days / 7)} wk`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  return `${Math.floor(days / 365)} yr`;
}

/** "" for no name. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0];

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
