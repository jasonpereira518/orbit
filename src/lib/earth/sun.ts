/**
 * Where the sun is, and what that makes the time of day in a city.
 *
 * Good to about a hundredth of a degree for this century, from the US Naval Observatory's short
 * formula: far finer than the soft edge of dusk it draws. `scripts/smoke-earth-sun.ts` holds it to
 * the almanac.
 */
import { shortTurn } from "@/lib/earth/camera";
import type { LatLon } from "@/lib/earth/earth-types";

const RAD = Math.PI / 180;

/** The place with the sun straight overhead. */
export function sunAt(ms: number): LatLon {
  const days = ms / 86_400_000 - 10_957.5; // since noon on 1 January 2000
  const orbit = (357.528 + 0.9856003 * days) * RAD;
  const along = (280.46 + 0.9856474 * days + 1.915 * Math.sin(orbit) + 0.02 * Math.sin(2 * orbit)) * RAD;
  const tilt = 23.439 * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along)) / RAD;
  const turned = 280.46061837 + 360.98564736629 * days; // how far the Earth itself has turned
  return { lat: Math.asin(Math.sin(tilt) * Math.sin(along)) / RAD, lon: shortTurn(turned % 360, right) };
}

/** How high the sun stands: 1 overhead, 0 on the horizon, -1 under your feet. */
export function sunHeight(sun: LatLon, at: LatLon): number {
  return Math.sin(sun.lat * RAD) * Math.sin(at.lat * RAD) + Math.cos(sun.lat * RAD) * Math.cos(at.lat * RAD) * Math.cos((at.lon - sun.lon) * RAD);
}

export type DayPart = "day" | "sunrise" | "sunset" | "night";
/** Within six degrees of the horizon either way it is neither day nor night. */
const LOW = Math.sin(6 * RAD);
export function dayPart(sun: LatLon, at: LatLon): DayPart {
  const height = sunHeight(sun, at);
  if (height > LOW) return "day";
  if (height < -LOW) return "night";
  return shortTurn(at.lon, sun.lon) > 0 ? "sunrise" : "sunset";
}

const clocks = new Map<string, Intl.DateTimeFormat | null>();
/** "4:42 PM", the way the reader writes it. Empty where the browser doesn't know the zone. */
export function timeIn(zone: string, ms: number, locale?: string): string {
  const key = `${zone} ${locale ?? ""}`;
  let clock = clocks.get(key);
  if (clock === undefined) {
    try {
      clock = zone ? new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: zone }) : null;
    } catch {
      clock = null; // an old browser and a renamed zone
    }
    clocks.set(key, clock);
  }
  return clock?.format(ms) ?? "";
}
