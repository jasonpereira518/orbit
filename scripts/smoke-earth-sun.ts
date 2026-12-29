/**
 * Where the sun is over the Earth, and what time it is in a city.
 *
 * Day and night on this Earth are a claim about the real one, so they are held to the almanac:
 * the solstices, the equinox, and sunsets anyone in those cities can look up.
 *
 * Run: npx tsx scripts/smoke-earth-sun.ts
 */
import { dayPart, sunAt, sunHeight, timeIn } from "../src/lib/earth/sun";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const at = (iso: string) => Date.parse(iso);
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

console.log("\nThe seasons");
check("June's solstice: overhead at the Tropic of Cancer", near(sunAt(at("2026-06-21T08:25:00Z")).lat, 23.44, 0.02), sunAt(at("2026-06-21T08:25:00Z")));
check("December's: at the Tropic of Capricorn", near(sunAt(at("2026-12-21T20:50:00Z")).lat, -23.44, 0.02));
check("March's equinox: over the equator", near(sunAt(at("2026-03-20T14:46:00Z")).lat, 0, 0.03), sunAt(at("2026-03-20T14:46:00Z")));

console.log("\nThe hour");
// Noon by the clock and by the sun differ by up to 16 minutes, 4 degrees, over a year.
check("noon in London has the sun near Greenwich", near(sunAt(at("2026-04-15T12:00:00Z")).lon, 0, 0.3), sunAt(at("2026-04-15T12:00:00Z")));
check("early November runs 16 minutes ahead", near(sunAt(at("2026-11-03T12:00:00Z")).lon, -4.1, 0.15), sunAt(at("2026-11-03T12:00:00Z")));
check("mid February runs 14 behind", near(sunAt(at("2026-02-11T12:00:00Z")).lon, 3.55, 0.15), sunAt(at("2026-02-11T12:00:00Z")));
{
  const [a, b] = [sunAt(at("2026-12-28T18:00:00Z")).lon, sunAt(at("2026-12-28T19:00:00Z")).lon];
  check("it moves west, 15 degrees an hour", near(a - b, 15, 0.05), { a, b });
  const day = Array.from({ length: 48 }, (_, i) => sunAt(at("2026-12-28T00:00:00Z") + i * 1_800_000));
  check("and never leaves the map", day.every((s) => Math.abs(s.lon) <= 180 && Math.abs(s.lat) <= 23.5));
}

console.log("\nSunset, by the almanac");
// The sun's edge touches the horizon when its middle is 0.83 degrees under.
const SETTING = -0.0145;
const NEW_YORK = { lat: 40.71, lon: -74.01 };
const cities: [string, { lat: number; lon: number }, string][] = [
  ["New York, Dec 28, 4:36 PM", NEW_YORK, "2026-12-28T21:36:00Z"],
  ["New York, Jun 21, 8:31 PM", NEW_YORK, "2026-06-22T00:31:00Z"],
  ["San Francisco, Dec 28, 4:59 PM", { lat: 37.77, lon: -122.42 }, "2026-12-29T00:59:00Z"],
  ["London, Dec 28, 3:58 PM", { lat: 51.51, lon: -0.13 }, "2026-12-28T15:58:00Z"],
  ["Sydney, Dec 28, 8:08 PM", { lat: -33.87, lon: 151.21 }, "2026-12-28T09:08:00Z"],
];
for (const [name, place, iso] of cities) {
  const h = sunHeight(sunAt(at(iso)), place);
  // Three minutes of the sun going down.
  check(name, near(h, SETTING, 0.012), h);
}
check("overhead is 1", near(sunHeight({ lat: 10, lon: 50 }, { lat: 10, lon: 50 }), 1, 1e-9));
check("the other side of the world is -1", near(sunHeight({ lat: 10, lon: 50 }, { lat: -10, lon: -130 }), -1, 1e-9));

console.log("\nWhat to call it");
const part = (iso: string, place = NEW_YORK) => dayPart(sunAt(at(iso)), place);
check("1 PM is day", part("2026-12-28T18:00:00Z") === "day");
check("4:42 PM in December is sunset", part("2026-12-28T21:42:00Z") === "sunset", part("2026-12-28T21:42:00Z"));
check("7:20 AM is sunrise", part("2026-12-28T12:20:00Z") === "sunrise", part("2026-12-28T12:20:00Z"));
check("10 PM is night", part("2026-12-29T03:00:00Z") === "night");
check("4 AM is night", part("2026-12-28T09:00:00Z") === "night");
check("either side of the date line it still knows morning from evening", part("2026-12-28T17:10:00Z", { lat: -36.85, lon: 174.76 }) === "sunrise" && part("2026-12-28T07:45:00Z", { lat: -36.85, lon: 174.76 }) === "sunset", [part("2026-12-28T17:10:00Z", { lat: -36.85, lon: 174.76 }), part("2026-12-28T07:45:00Z", { lat: -36.85, lon: 174.76 })]);

console.log("\nThe time there");
const now = at("2026-12-28T21:42:30Z");
check("New York", timeIn("America/New_York", now, "en-US") === "4:42 PM", timeIn("America/New_York", now, "en-US"));
check("half-hour zones are real", timeIn("Asia/Kolkata", now, "en-US") === "3:12 AM", timeIn("Asia/Kolkata", now, "en-US"));
check("summer time is kept", timeIn("America/New_York", at("2026-07-01T21:42:00Z"), "en-US") === "5:42 PM");
check("in the reader's own way of writing it", timeIn("Europe/London", now, "en-GB") === "21:42", timeIn("Europe/London", now, "en-GB"));
check("a zone this browser has never heard of says nothing", timeIn("Mars/Olympus", now) === "" && timeIn("", now) === "");

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
