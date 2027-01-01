/**
 * Makes `src/lib/earth/cities.json`, the list behind "Your people on Earth", from three GeoNames
 * files (https://download.geonames.org/export/dump/, CC BY 4.0, credited in the Places list):
 * `cities5000.txt` (inside cities5000.zip), `admin1CodesASCII.txt` and `countryInfo.txt`.
 *
 *   npx tsx scripts/data/build-city-list.ts <folder with the three files>
 *
 * Largest first, because `matchPlace` breaks ties by population. Other names are kept only for
 * large cities ("Bombay", "Bangalore"), in Latin letters: most of the original file is those.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePlace } from "../../src/lib/earth/match-place";

const from = process.argv[2];
if (!from) throw new Error("Say which folder holds the GeoNames files.");
const table = (file: string) =>
  readFileSync(join(from, file), "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));

/** Cities whose official name isn't what anyone calls them. */
const CALLED: Record<string, string> = { "5128581": "New York", "2886242": "Cologne" };
const OTHER_NAMES_FROM = 150_000;
/** "Thāne" is a transliteration, not a spelling: nobody in Thane writes the bar. */
const plainVowels = (name: string) => name.normalize("NFD").replace(/\u0304/g, "").normalize("NFC");
/** A few names have an editor's note in them. "Halle (Saale)" is just its name. */
const withoutNotes = (name: string) => name.replace(/ DUPLICATE OF .*$| \((historical|village)\)$/i, "");

const cities = table("cities5000.txt")
  .map((r) => ({ id: r[0], name: CALLED[r[0]] ?? plainVowels(withoutNotes(r[1])), official: withoutNotes(r[1]), ascii: withoutNotes(r[2]), others: r[3], lat: Number(r[4]), lon: Number(r[5]), country: r[8], region: r[10], people: Number(r[14]), zone: r[17] }))
  .sort((a, b) => b.people - a.people || Number(a.id) - Number(b.id));

/** Each city says which of these it is in, by number. */
const zones = [...new Set(cities.map((c) => c.zone))];
const lines = cities.map((c) => {
  const own = normalizePlace(c.name);
  const others = new Set([normalizePlace(c.ascii), normalizePlace(c.official)]);
  if (c.people >= OTHER_NAMES_FROM) {
    // Four letters or more: the short ones are airport codes and other cities' initials.
    for (const other of c.others.split(",")) if (/^[A-Za-zÀ-ɏ' .-]{4,24}$/.test(other)) others.add(normalizePlace(other));
  }
  others.delete(own);
  others.delete("");
  return [c.name, [...others].join(";"), c.country, c.region, c.lat.toFixed(2), c.lon.toFixed(2), zones.indexOf(c.zone)].join("\t");
});

const used = new Set(cities.map((c) => `${c.country}.${c.region}`));
const regions = table("admin1CodesASCII.txt").filter((r) => used.has(r[0])).map((r) => `${r[0]}\t${r[1]}`);
const countries = table("countryInfo.txt").map((r) => `${r[0]}\t${r[4]}`);

const out = "src/lib/earth/cities.json";
writeFileSync(out, `${JSON.stringify({ cities: lines.join("\n"), regions: regions.join("\n"), countries: countries.join("\n"), zones: zones.join("\n") })}\n`);
console.log(`${lines.length} towns, ${regions.length} regions, ${countries.length} countries: ${(readFileSync(out).length / 1e6).toFixed(2)} MB`);
