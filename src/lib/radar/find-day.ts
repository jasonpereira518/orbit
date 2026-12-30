/**
 * A web find that says a date and no time. Midnight UTC, how JavaScript reads one, is the evening
 * before in the US, so it is kept at 10:00 UTC, which falls on the date itself from Hawaii to New
 * Zealand. The odd millisecond, which no published start has, marks that the time means nothing.
 */
const DAY_MS = 86_400_000;
const DAY_ONLY_MS = 10 * 3_600_000 + 1;

/** `midnightUtc` is the date as `new Date("2026-11-20")` reads it. */
export function dayOnly(midnightUtc: Date): Date {
  return new Date(midnightUtc.getTime() + DAY_ONLY_MS);
}

export function isDayOnly(at: Date): boolean {
  return at.getTime() % DAY_MS === DAY_ONLY_MS;
}

/** The start to save an event with: Events keeps a day with no time at midnight UTC. */
export function eventStart(at: Date | null): Date | null {
  return at && isDayOnly(at) ? new Date(at.getTime() - DAY_ONLY_MS) : at;
}
