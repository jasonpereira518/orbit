/**
 * The wall clock of a time zone. In a file of its own because both reminders and Radar read it:
 * taking it from Radar's digest tied reminders to Radar and back again.
 */
const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** `now` on the wall clock of `tz`: the weekday (0 = Sunday), hour, and calendar day. */
export function localClock(now: Date, tz: string): { weekday: number; hour: number; ymd: string } {
  let fmt = clockFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "2-digit",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    clockFormatters.set(tz, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? "");
  return { weekday, hour: Number(parts.hour) % 24, ymd: `${parts.year}-${parts.month}-${parts.day}` };
}
