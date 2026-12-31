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
import { AREA_KM, distanceKm } from "../src/lib/earth/distance";
import { groupPlaces } from "../src/lib/earth/group-places";
import { timeIn } from "../src/lib/earth/sun";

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
  // The larger namesake is in Senegal, and in Florida.
  "Greater St. Louis": "St. Louis, US.MO",
  "Saint-Louis, Senegal": "Saint-Louis, SN.14",
  "Princeton": "Princeton, US.NJ",
  "Princeton, FL": "Princeton, US.FL",
  "Tampa Bay Area": "Tampa, US.FL",
  "Taipei City, Taiwan": "Taipei, TW.04",
  "Kansas City, Missouri, United States": "Kansas City, US.MO",
  "St. John's, Newfoundland": "St. John's, CA.05",
});
console.log("\nA town the list doesn't have is not its namesake in another state");
expect({
  "Hamilton, New York, United States": null,
  "Hamilton, New York": null,
  "Woodstock, Vermont, United States": null,
  "Portland, Michigan, United States": null,
  "Cairo, Illinois, United States": null,
  "Banner Elk, North Carolina": null,
  // The state's name after a city is still the state, and the city is still the city.
  "New York, United States": "New York, US.NY",
  "Remote, New York": "New York, US.NY",
  "Upper East Side, New York, NY": "New York, US.NY",
});

console.log("\nA state or a region is not a city of the same name somewhere else");
expect({
  "North Carolina": null,
  "South Carolina": null,
  "West Virginia": null,
  "North Macedonia": null,
  "Schleswig-Holstein": null,
  "Trinidad and Tobago": null,
  "Oklahoma, United States": null,
  "Oklahoma City, Oklahoma": "Oklahoma City, US.OK",
  "Quebec, Canada": null,
  "Quebec City, Quebec, Canada": "Québec, CA.10",
  "Bali": null,
  "Goa": null,
  "Goa, India": null,
  "Andalusia": null,
  "Andalusia, Alabama": "Andalusia, US.AL",
  "Tuscany": null,
  "Wales, United Kingdom": null,
  "Henan, China": null,
  "Mecca Region": "Makkah, SA.14",
  "Mecca, California": "Mecca, US.CA",
  "Lima Region, Peru": "Lima, PE.LMA",
  "Greater Accra Region, Ghana": "Accra, GH.01",
  "Victoria, Australia": null,
  "Victoria, Canada": "Victoria, CA.02",
  "Córdoba": "Córdoba, AR.05",
  "Valencia, Spain": "Valencia, ES.60",
});

console.log("\nPostcodes, short states and countries in their own language");
expect({
  "Portland, ME 04101": "Portland, US.ME",
  "Portland ME 04101": "Portland, US.ME",
  "Cambridge, MA 02139": "Cambridge, US.MA",
  "Cambridge, MA, 02139-4307": "Cambridge, US.MA",
  "Birmingham, AL 35203": "Birmingham, US.AL",
  "Springfield, IL 62701, USA": "Springfield, US.IL",
  "London SW1A 1AA": "London, GB.ENG",
  "Toronto, ON M5V 2T6": "Toronto, CA.08",
  "75001 Paris, France": "Paris, FR.11",
  "Cambridge, Mass.": "Cambridge, US.MA",
  "Portland, N. Carolina": null,
  "Valencia, España": "Valencia, ES.60",
  "Amsterdam, The Netherlands": "Amsterdam, NL.07",
  "Hamburg, Deutschland": "Hamburg, DE.04",
  "123 Main St, Springfield, IL": "Springfield, US.IL",
});

console.log("\nText after a shared name that can't be read leaves it open");
expect({
  "Cambridge, Zzyzx": null,
  "Springfield, near the lake": null,
  "Birmingham, 日本": null,
  "Richmond, London": "Richmond, GB.ENG",
  "Soho, London": "Soho, GB.ENG",
  "Nowhere Row, London": "London, GB.ENG",
  // Nobody means the other Paris, or there is only one.
  "Paris, 5e arrondissement": "Paris, FR.11",
  "London, Shoreditch": "London, GB.ENG",
  "Bengaluru, near the lake": "Bengaluru, IN.19",
  "Cambridge, near MIT, MA": "Cambridge, US.MA",
  // A second city that is near says which one, and two offices are not a riddle.
  "Boston - Cambridge": "Boston, US.MA",
  "Cambridge, Boston": "Cambridge, US.MA",
  "London / New York": "London, GB.ENG",
  "Thane, Mumbai": "Thane, IN.16",
  "New Orleans, LA": "New Orleans, US.LA",
  "Palo Alto, Bay Area": "Palo Alto, US.CA",
});

console.log("\nEvery name in the list, the long way round");
{
  const regions = cityList.regions.split("\n").map((l) => l.split("\t"));
  const country = (code: string) => index.countryName(code.slice(0, 2));
  // Several places have a Santa Cruz region; a town in any of them will do.
  const called = new Map<string, Set<string>>();
  for (const [code, name] of regions) called.set(name, (called.get(name) ?? new Set()).add(code));
  const inside = (c: City, name: string) => called.get(name)!.has(`${c.country}.${c.region}`);
  // One of the world's big cities may share a region's name: Buenos Aires is not in Buenos Aires.
  const known = (c: City) => c.rank < 2_000 || c.name === index.countryName(c.country);
  // Senegal's Saint-Louis on its own is read as Missouri's, on purpose.
  const strays = regions.filter(([, name]) => name !== "Saint-Louis").flatMap(([code, name]) => [name, `${name}, ${country(code)}`].filter((t) => { const c = matchPlace(index, t); return c && !inside(c, name) && !known(c); }));
  check(`none of the ${regions.length.toLocaleString()} regions is a small town elsewhere`, strays.length === 0, `${strays.length}: ${strays.slice(0, 6).join("; ")}`);
  const states = regions.filter(([code]) => /^(US|CA|AU)\./.test(code));
  const asCity = states.filter(([, name]) => matchPlace(index, name)).map(([, name]) => name);
  check("of the American, Canadian and Australian states, only New York is a city", asCity.join() === "New York", asCity);
  check("no name carries GeoNames' own notes", !index.cities.some((c) => /https?:|DUPLICATE|\((historical|village)\)/i.test(c.name)));
  // A few are three neighborhoods in one name, "Fenway/Kenmore", which nobody types.
  const us = index.cities.filter((c) => c.country === "US" && !/\/| - |,/.test(c.name));
  const lost = us.filter((c) => { const got = matchPlace(index, `${c.name}, ${c.region}`); return !got || got.region !== c.region || got.country !== "US"; });
  check(`all ${us.length.toLocaleString()} American towns are found by “Town, ST”`, lost.length === 0, `${lost.length}: ${lost.slice(0, 6).map((c) => `${c.name}, ${c.region}`).join("; ")}`);
}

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
{
  const [area] = triangle.places;
  check("up close it is three towns", area?.towns?.map((t) => `${t.name} ${t.count}`).join() === "Chapel Hill 21,Durham 4,Raleigh 3", area?.towns);
  check("each where it really is", Math.abs(area!.towns![1].lat - 35.99) < 0.03 && Math.abs(area!.towns![1].lon + 78.9) < 0.03, area?.towns?.[1]);
  check("whose people add up", area?.towns?.reduce((n, t) => n + t.count, 0) === area?.count);
  check("and who can be found again, a town at a time", area?.towns?.map((t) => t.typed.length).join() === "2,1,1" && area?.towns?.flatMap((t) => t.typed).sort().join() === [...area!.typed].sort().join(), area?.towns?.map((t) => t.typed));
  check("no town answers to its area's number, or to anyone else's", new Set([area!.id, ...area!.towns!.map((t) => t.id)]).size === 4 && area!.towns!.every((t) => t.id < 0), area?.towns?.map((t) => t.id));
  check("not even in the largest city of all", groupPlaces(index, [{ text: index.cities[0].name, count: 1 }, { text: "Suzhou", count: 1 }]).places.flatMap((p) => p.towns ?? []).every((t) => t.id < 0));
}
const one = groupPlaces(index, rows({ "Austin, TX": 6 }));
check("a city on its own has no towns", one.places[0]?.towns === undefined && one.places[0]?.zone === "America/Chicago", one.places[0]);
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
{
  const zoneOf = (typed: string) => matchPlace(index, typed)?.zone;
  const want: Record<string, string> = { "New York": "America/New_York", "San Francisco": "America/Los_Angeles", London: "Europe/London", Mumbai: "Asia/Kolkata", Phoenix: "America/Phoenix", Sydney: "Australia/Sydney" };
  const wrong = Object.entries(want).filter(([typed, zone]) => zoneOf(typed) !== zone).map(([typed]) => `${typed}: ${zoneOf(typed)}`);
  check("every city knows its time zone", wrong.length === 0, wrong);
  const unknown = [...new Set(index.cities.map((c) => c.zone))].filter((z) => timeIn(z, 0) === "");
  check("and every zone is one a clock can read", unknown.length === 0, unknown);
}
check("it is ready in well under a second", builtIn < 1_500, `${Math.round(builtIn)} ms`);
const t0 = performance.now();
for (let i = 0; i < 5_000; i++) matchPlace(index, i % 2 ? "Raleigh-Durham-Chapel Hill Area" : `Nowhere ${i}, United States`);
check("5,000 different places take well under a second", performance.now() - t0 < 1_500, `${Math.round(performance.now() - t0)} ms`);

// A large network, all over the world. Every page of people and every search does this again.
const world = index.cities.filter((_, i) => i % 3 === 0).slice(0, 5_000).map((c) => ({ text: `${c.name}, ${index.regionName(c)}, ${index.countryName(c.country)}`, count: 1 }));
const g0 = performance.now();
const lit = groupPlaces(index, world);
const took = performance.now() - g0;
check("5,000 different cities become lights in a moment", took < 5_000, `${Math.round(took)} ms`);
// Read once: change what is remembered for one of them, and that is what comes back.
const austin = matchPlace(index, "Austin, TX")!;
for (const { text } of world) index.read.set(text, austin);
check("and are not read again the next time", lit.places.length > 1_000 && groupPlaces(index, world).places.length === 1, lit.places.length);

console.log("\nOne odd contact can't break it for everyone");
for (const odd of ["constructor", "toString", "__proto__", "Austin, constructor"]) {
  let got: string | null = "threw";
  try { got = find(odd); } catch {}
  check(`${odd} is just text`, got !== "threw");
}
for (const [what, text] of [["digits and letters without end", `${"1日".repeat(14)} a`], ["200 commas", `${"a,".repeat(99)}a`], ["200 slashes", "a/".repeat(99)], ["one long word", "9".repeat(199) + "x"]] as const) {
  const from = performance.now();
  matchPlace(index, text);
  const took = performance.now() - from;
  check(`${what} is read at once`, took < 50, `${Math.round(took)} ms`);
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nEvery light is a city someone is really in.");
