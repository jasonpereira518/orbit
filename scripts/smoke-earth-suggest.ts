/**
 * The cities offered while you type where someone lives, on the Earth's "No city yet" list.
 *
 * What is picked here is saved to someone's profile and read back as a light, so the one thing
 * that must never happen is offering a city that lights up as another. The rest is that the city
 * you mean is near the top, and that a state or a country is never taken for one.
 *
 * Run: npx tsx scripts/smoke-earth-suggest.ts
 */
import cityList from "../src/lib/earth/cities.json";
import { buildCityIndex, matchPlace, type City } from "../src/lib/earth/match-place";
import { CITY_OFFERS, FULLEST, cityText, fullestCities, suggestCities } from "../src/lib/earth/suggest-cities";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

const index = buildCityIndex(cityList);
const NOBODY = new Map<City, number>();
const city = (text: string) => matchPlace(index, text)!;
const offers = (typed: string, here: ReadonlyMap<City, number> = NOBODY) => suggestCities(index, typed, here).cities;
const texts = (typed: string, here?: ReadonlyMap<City, number>) => offers(typed, here).map((c) => c.text);

console.log("\nThe city you mean comes first");
for (const [typed, wanted] of Object.entries({
  aus: "Austin, Texas",
  austin: "Austin, Texas",
  "austin tx": "Austin, Texas",
  "Austin, TX": "Austin, Texas",
  "austin, m": "Austin, Minnesota",
  "austin mi": "Austin, Minnesota",
  "springfield, il": "Springfield, Illinois",
  nyc: "New York, New York",
  sf: "San Francisco, California",
  bombay: "Mumbai, India",
  münch: "Munich, Germany",
  zurich: "Zürich, Switzerland",
  "Zürich": "Zürich, Switzerland",
  "chapel h": "Chapel Hill, North Carolina",
  "são p": "São Paulo, Brazil",
  "paris": "Paris, France",
  "paris, te": "Paris, Texas",
  "london, on": "London, Ontario",
  singapore: "Singapore",
  "san fr": "San Francisco, California",
  "  Lisb ": "Lisbon, Portugal",
})) check(`${JSON.stringify(typed)} → ${wanted}`, texts(typed)[0] === wanted, texts(typed));

console.log("\nWhere it is, in words");
const [austin] = offers("austin");
check("a state and a country", austin.name === "Austin" && austin.where === "Texas, United States", austin);
const [lisbon] = offers("lisbon");
check("a region with the city's own name isn't said twice", lisbon.name === "Lisbon" && !lisbon.where.startsWith("Lisbon"), lisbon);
check("two cities of one name can be told apart", new Set(offers("springfield").map((c) => `${c.name} ${c.where}`)).size === offers("springfield").length, offers("springfield"));

console.log("\nPeople you already know there");
const here = new Map([[city("Durham, NC"), 6], [city("Paris, Texas"), 1]]);
check("lead", texts("dur", here)[0] === "Durham, North Carolina", texts("dur", here));
check("with how many", offers("dur", here)[0].here === 6 && offers("dur", here)[1].here === 0, offers("dur", here));
check("but not over a city everyone means", texts("paris", here)[0] === "Paris, France" && texts("paris", here).includes("Paris, Texas"), texts("paris", here));

console.log("\nNot a city");
for (const typed of ["remote", "Remote", "zzzz", "", "   ", "!!!", "12345", "somewhere nice"]) check(`${JSON.stringify(typed)} offers nothing`, offers(typed).length === 0, texts(typed));
for (const typed of ["Texas", "texas", "India", "north carolina", "UK", "TX"]) check(`${JSON.stringify(typed)} is a state or a country`, suggestCities(index, typed, NOBODY).wide, texts(typed));
for (const typed of ["aus", "austin", "new york", "singapore", "nyc", "san"]) check(`${JSON.stringify(typed)} isn't`, !suggestCities(index, typed, NOBODY).wide);

console.log("\nA city called just what was typed is always there");
for (const typed of ["bath", "nice", "cary", "bar", "reading"]) check(typed, offers(typed).some((c) => c.name.toLowerCase() === typed), texts(typed));

console.log("\nWhat is picked is what lights up");
const letters = "abcdefghijklmnopqrstuvwxyz";
const typedTwo = [...letters].flatMap((a) => [...letters].map((b) => a + b));
const names = index.cities.filter((_, i) => i % 97 === 0).map((c) => c.name.slice(0, 5));
const started = performance.now();
let asked = 0;
const wrong: string[] = [];
const twice: string[] = [];
const long: string[] = [];
for (const typed of [...typedTwo.filter((_, i) => i % 3 === 0), ...names]) {
  const got = offers(typed);
  asked++;
  for (const o of got) {
    const back = matchPlace(index, o.text);
    if (!back || back.name !== o.name || cityText(index, back) !== o.text) wrong.push(`${typed}: ${o.text}`);
  }
  if (new Set(got.map((o) => o.text)).size !== got.length) twice.push(typed);
  if (got.length > CITY_OFFERS) long.push(typed);
}
const each = (performance.now() - started) / asked;
check(`every city offered for ${asked} beginnings reads back as itself`, wrong.length === 0, wrong.slice(0, 8));
check("none is offered twice", twice.length === 0, twice.slice(0, 8));
check("five at most", long.length === 0, long);
check("in no time", each < 60, `${each.toFixed(1)} ms each`);
let readable = 0;
for (const c of index.cities.slice(0, 5_000)) if (cityText(index, c) !== null) readable++;
check("nearly every large city can be offered", readable > 4_850, readable);

console.log("\nYour fullest cities, before anything is typed");
const many = new Map([[city("Durham, NC"), 6], [city("London, UK"), 9], [city("Austin, TX"), 6], [city("Tokyo, Japan"), 1], [city("Boston, MA"), 2]]);
const full = fullestCities(index, many);
check("four of them, fullest first, larger first when it's a draw", full.length === FULLEST && full.map((c) => c.name).join() === "London,Austin,Durham,Boston", full.map((c) => c.name));
check("none for a new account", fullestCities(index, NOBODY).length === 0);

console.log("\nWhatever is pasted in");
for (const typed of ["a".repeat(300), "1日".repeat(100), "a, ".repeat(100), "new ".repeat(75), "\u0000austin", "<b>austin</b>", "%_%"]) {
  const from = performance.now();
  offers(typed);
  const took = performance.now() - from;
  check(`${JSON.stringify(typed.slice(0, 14))}… is answered quickly`, took < 200, `${took.toFixed(0)} ms`);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nThe city you pick is the city that lights up.");
