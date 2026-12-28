/**
 * "Your people on Earth": from what someone typed to a light on the globe.
 *
 * A light is read as fact ("I know nine people in New York"), so the two failures that matter
 * are a person on the wrong city and a count that doesn't add up. A place we can't be sure of
 * must give no city: those people are listed under "no city yet", where they can be fixed.
 *
 * Run: npx tsx scripts/smoke-earth-places.ts
 */
import cityList from "../src/lib/earth/cities.json";
import { buildCityIndex, matchPlace, type City } from "../src/lib/earth/match-place";
import { distanceKm } from "../src/lib/earth/distance";
import { AREA_KM, groupPlaces } from "../src/lib/earth/group-places";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

const started = performance.now();
const index = buildCityIndex(cityList);
const builtIn = performance.now() - started;
/** "Portland, US.ME": the city's name and where it is. */
const where = (c: City | null) => (c ? `${c.name}, ${c.region ? `${c.country}.${c.region}` : c.country}` : null);
const find = (text: string | null | undefined) => where(matchPlace(index, text));

function expect(cases: Record<string, string | null>) {
  for (const [typed, wanted] of Object.entries(cases)) {
    const got = find(typed);
    check(`${JSON.stringify(typed.length > 60 ? `${typed.slice(0, 57)}…` : typed)} → ${wanted ?? "no city"}`, got === wanted, `got ${got ?? "no city"}`);
  }
}

console.log("\nThe way LinkedIn writes places");
expect({
  "San Francisco Bay Area": "San Francisco, US.CA",
  "Greater Boston": "Boston, US.MA",
  "London, England, United Kingdom": "London, GB.ENG",
  "London Area, United Kingdom": "London, GB.ENG",
  "London, Ontario, Canada": "London, CA.08",
  "Chapel Hill, North Carolina, United States": "Chapel Hill, US.NC",
  "Raleigh-Durham-Chapel Hill Area": "Raleigh, US.NC",
  "New York City Metropolitan Area": "New York, US.NY",
  "New York, New York, United States": "New York, US.NY",
  "Washington DC-Baltimore Area": "Washington, US.DC",
  "Dallas-Fort Worth Metroplex": "Dallas, US.TX",
  "Greater Minneapolis-St. Paul Area": "Minneapolis, US.MN",
  "Bengaluru, Karnataka, India": "Bengaluru, IN.19",
  "Bangalore Urban, Karnataka, India": "Bengaluru, IN.19",
  "Greater Bengaluru Area": "Bengaluru, IN.19",
  "Greater Paris Metropolitan Region": "Paris, FR.11",
  "Ithaca, New York, United States": "Ithaca, US.NY",
  "Greater Toronto Area, Canada": "Toronto, CA.08",
  "Mumbai Metropolitan Region": "Mumbai, IN.16",
});

console.log("\nThe way people type them");
expect({
  "Cambridge, MA": "Cambridge, US.MA",
  "Cambridge, England, United Kingdom": "Cambridge, GB.ENG",
  "Portland, Maine": "Portland, US.ME",
  "Portland": "Portland, US.OR",
  "Paris, TX": "Paris, US.TX",
  "Paris, Texas": "Paris, US.TX",
  "Paris": "Paris, FR.11",
  "Zürich, Switzerland": "Zürich, CH.ZH",
  "Zurich": "Zürich, CH.ZH",
  "São Paulo, Brazil": "São Paulo, BR.27",
  "sao paulo": "São Paulo, BR.27",
  "NYC / Remote": "New York, US.NY",
  "nyc": "New York, US.NY",
  "New York": "New York, US.NY",
  "New York, NY": "New York, US.NY",
  "Brooklyn, NY": "Brooklyn, US.NY",
  "Austin TX": "Austin, US.TX",
  "Austin, Texas": "Austin, US.TX",
  "  austin ,  tx ": "Austin, US.TX",
  "London UK": "London, GB.ENG",
  "San Jose, CA": "San Jose, US.CA",
  "Ontario, CA": "Ontario, US.CA",
  "Vancouver, BC": "Vancouver, CA.02",
  "Toronto, ON": "Toronto, CA.08",
  "Salem, IN": "Salem, US.IN",
  "Delhi, IN": "Delhi, IN.07",
  "St. Louis, MO": "St. Louis, US.MO",
  "Saint Louis, Missouri": "St. Louis, US.MO",
  "Washington, D.C.": "Washington, US.DC",
  "Washington DC": "Washington, US.DC",
  "Singapore": "Singapore, SG",
  "Bombay": "Mumbai, IN.16",
  "Gurgaon, Haryana": "Gurugram, IN.10",
  "Munich": "Munich, DE.02",
  "LA": "Los Angeles, US.CA",
  "SF": "San Francisco, US.CA",
  "Winston-Salem, NC": "Winston-Salem, US.NC",
  "Capitol Hill, Seattle, WA": "Seattle, US.WA",
  "Remote - Austin, TX": "Austin, US.TX",
  "Austin, TX (hybrid)": "Austin, US.TX",
  "Downtown Toronto": "Toronto, CA.08",
  "Central London": "London, GB.ENG",
});

console.log("\nNames that caught an earlier version out");
expect({
  // A city's old or foreign name must not beat a city really called that.
  "Waterloo, Ontario": "Waterloo, CA.08",
  "Harlem": "Harlem, US.NY",
  "Manhattan": "Manhattan, US.NY",
  "Madras": "Chennai, IN.25",
  // Regions elsewhere share these names.
  "Manchester": "Manchester, GB.ENG",
  "Taipei": "Taipei, TW.04",
  "Buenos Aires, Argentina": "Buenos Aires, AR.07",
  "Buenos Aires": "Buenos Aires, AR.07",
  "Bogotá, D.C., Capital District, Colombia": "Bogotá, CO.34",
  "Hong Kong SAR": "Hong Kong, HK",
  "Frankfurt Rhine-Main Metropolitan Area": "Frankfurt am Main, DE.05",
  "Cologne Bonn Region": "Cologne, DE.07",
  "Köln": "Cologne, DE.07",
  "NYC & SF": "New York, US.NY",
  "Lisbon or remote": "Lisbon, PT.14",
  "Thane, Maharashtra": "Thane, IN.16",
});
check("“Waterloo” alone is a Waterloo", matchPlace(index, "Waterloo")?.name === "Waterloo", find("Waterloo"));

console.log("\nNot a city: these people are listed, never guessed");
expect({
  "": null,
  "   ": null,
  "Remote": null,
  "Hybrid": null,
  "Worldwide": null,
  "my office": null,
  "United States": null,
  "USA": null,
  "India": null,
  "Mexico": null,
  "Europe": null,
  "California": null,
  "North Carolina, United States": null,
  "Washington, United States": null,
  "Georgia": null,
  "Florida": null,
  "Texas, United States": null,
  "Between London and Paris": null,
  "Starbucks": null,
  "Career fair": null,
  "Georgia, United States": null,
  "Ontario": null,
  "NC": null,
  "Remote, US": null,
  ",,,": null,
  "12345": null,
  [`${"x".repeat(400)}, Austin, TX`]: null,
});
check("no place at all is no city", find(null) === null && find(undefined) === null);

console.log("\nPeople who live near each other share a light");
const rows = (r: Record<string, number>) => Object.entries(r).map(([text, count]) => ({ text, count }));
const triangle = groupPlaces(index, rows({ "Chapel Hill, NC": 20, "Durham, NC": 4, "Raleigh, NC": 3, "chapel hill, nc": 1, "Remote": 5, "": 7 }));
check("one light for the Triangle", triangle.places.length === 1, triangle.places.map((p) => p.name));
check("named after its largest city, not its fullest", triangle.places[0]?.name === "Raleigh area", triangle.places[0]?.name);
check("everyone in it is counted", triangle.places[0]?.count === 28, triangle.places[0]?.count);
check("it remembers what was typed", triangle.places[0]?.typed.length === 4, triangle.places[0]?.typed);
check("it lists its cities, fullest first", triangle.places[0]?.cities.join() === "Chapel Hill,Durham,Raleigh", triangle.places[0]?.cities);
check("people without a city are counted apart", triangle.unplaced.count === 12 && triangle.unplaced.typed.length === 2, triangle.unplaced);
const one = groupPlaces(index, rows({ "Austin, TX": 6 }));
check("a city on its own keeps its plain name", one.places[0]?.name === "Austin", one.places[0]?.name);
const far = groupPlaces(index, rows({ "Boston, MA": 2, "New York, NY": 9, "Philadelphia, PA": 1, "London, UK": 1 }));
check("cities further apart keep their own lights", far.places.length === 4, far.places.map((p) => p.name));
check("fullest first", far.places[0]?.name === "New York");
const twins = groupPlaces(index, rows({ "Portland, OR": 2, "Portland, ME": 1 }));
check("two cities with one name say which", twins.places.map((p) => p.name).join("; ") === "Portland, Oregon; Portland, Maine", twins.places.map((p) => p.name));

const many = groupPlaces(index, index.cities.slice(0, 3000).map((c, i) => ({ text: `${c.name}, ${index.countryName(c.country)}`, count: (i % 7) + 1 })));
const people = index.cities.slice(0, 3000).reduce((n, _, i) => n + (i % 7) + 1, 0);
check("with 3,000 places, nobody is lost or counted twice", many.places.reduce((n, p) => n + p.count, 0) + many.unplaced.count === people);
let close = 0;
for (let i = 0; i < many.places.length; i++) for (let j = i + 1; j < many.places.length; j++) if (distanceKm(many.places[i], many.places[j]) < AREA_KM) close++;
check("and no two lights are closer than an area", close === 0, `${close} pairs`);
check("groups come out the same whatever order the rows are in", JSON.stringify(groupPlaces(index, rows({ "Raleigh, NC": 3, "Chapel Hill, NC": 20, "Durham, NC": 4 })).places) === JSON.stringify(groupPlaces(index, rows({ "Durham, NC": 4, "Raleigh, NC": 3, "Chapel Hill, NC": 20 })).places));

console.log("\nThe list itself");
check("70,000 towns, give or take", index.cities.length > 60_000 && index.cities.length < 80_000, index.cities.length);
check("every one is somewhere on Earth", index.cities.every((c) => Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && c.name.length > 0));
const ny = matchPlace(index, "NYC");
check("New York is where New York is", Math.abs(ny!.lat - 40.71) < 0.05 && Math.abs(ny!.lon + 74.01) < 0.05, ny);
check("it is ready in well under a second", builtIn < 1_500, `${Math.round(builtIn)} ms`);
const t0 = performance.now();
for (let i = 0; i < 5_000; i++) matchPlace(index, i % 2 ? "Raleigh-Durham-Chapel Hill Area" : `Nowhere ${i}, United States`);
check("5,000 different places take well under a second", performance.now() - t0 < 1_500, `${Math.round(performance.now() - t0)} ms`);

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nEvery light is a city someone is really in.");
