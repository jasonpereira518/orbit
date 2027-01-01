/**
 * From a typed place ("Greater Boston", "Austin TX", "Bengaluru, Karnataka, India") to a city.
 *
 * `contacts.location` is free text from a dozen sources, so this is a reading, not a lookup:
 * find the part that names a city, then let the rest of the text ("TX", "India") choose
 * between cities of that name. When the text names only a state or a country, a city that isn't
 * where the text says it is, or one of several namesakes without saying which in words we know,
 * there is no answer. A light on the wrong city is worse than a person listed under "no city yet".
 *
 * Pure, and server-only in practice: the city list it reads is 3 MB (`cities.json`, made by
 * `scripts/data/build-city-list.ts` from GeoNames).
 */
import { distanceKm } from "@/lib/earth/distance";

export type City = {
  /** Its line in the list, which is in order of population: lower is larger. */
  rank: number;
  name: string;
  /** ISO 3166 two-letter code. */
  country: string;
  /** GeoNames' first-level division: a postal code in the US ("NC"), usually a number elsewhere. */
  region: string;
  lat: number;
  lon: number;
  /** "America/New_York", for the time there. */
  zone: string;
};
export type CityList = { cities: string; regions: string; countries: string; zones: string };
export type CityIndex = {
  cities: City[];
  byName: Map<string, City[]>;
  /** Normalized region name or abbreviation, to "US.NC" keys. */
  regions: Map<string, Set<string>>;
  countries: Map<string, string>;
  regionName: (city: City) => string | null;
  countryName: (code: string) => string;
  /** What has been read so far: the typed text and its city, and nothing about whose it is. */
  read: Map<string, City | null>;
};

const MAX_TYPED = 200;

/** "St. Louis" and "Saint-Louis" to "st louis"; "Zürich" to "zurich". */
export function normalizePlace(text: string): string {
  // Most of the list is plain letters, and it is read 70,000 names at a time.
  if (/^[A-Za-z]+( [A-Za-z]+)*$/.test(text) && !/saint/i.test(text)) return text.toLowerCase();
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .replace(/æ/g, "ae")
    .replace(/['’‘`.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\bsaint\b/g, "st")
    .trim();
}

/** What people write for a city that no list has, or that has a larger namesake nobody means. */
const NICKNAMES = new Map(Object.entries({
  nyc: "new york, ny",
  "new york metropolitan": "new york, ny",
  la: "los angeles, california",
  sf: "san francisco, california",
  "san francisco bay": "san francisco, california",
  "sf bay": "san francisco, california",
  bay: "san francisco, california",
  "silicon valley": "san jose, california",
  dfw: "dallas, texas",
  "dallas fort worth": "dallas, texas",
  "washington dc": "washington, dc",
  "washington d c": "washington, dc",
  dc: "washington, dc",
  dmv: "washington, dc",
  "research triangle": "raleigh, north carolina",
  "research triangle park": "raleigh, north carolina",
  "twin cities": "minneapolis, minnesota",
  philly: "philadelphia, pennsylvania",
  "tampa bay": "tampa, florida",
  "st louis": "st louis, missouri",
  princeton: "princeton, new jersey",
  "delhi ncr": "delhi, india",
  ncr: "delhi, india",
  "new delhi": "delhi, india",
  cdmx: "mexico city, mexico",
  madras: "chennai, india",
  "cologne bonn": "cologne, germany",
  "frankfurt rhine main": "frankfurt am main, germany",
}));

/** States and provinces as people shorten them. The two-letter US codes come from the list. */
const REGION_ABBREVIATIONS: Record<string, string> = {
  ala: "US.AL", ariz: "US.AZ", ark: "US.AR", calif: "US.CA", colo: "US.CO", conn: "US.CT", fla: "US.FL", ill: "US.IL",
  ind: "US.IN", kan: "US.KS", mass: "US.MA", mich: "US.MI", minn: "US.MN", miss: "US.MS", mont: "US.MT", neb: "US.NE",
  nev: "US.NV", okla: "US.OK", ore: "US.OR", penn: "US.PA", penna: "US.PA", tenn: "US.TN", tex: "US.TX", wash: "US.WA",
  wis: "US.WI", wisc: "US.WI", "n carolina": "US.NC", "s carolina": "US.SC", "n dakota": "US.ND", "s dakota": "US.SD",
  "w virginia": "US.WV", newfoundland: "CA.05", ont: "CA.08", que: "CA.10",
  ab: "CA.01", bc: "CA.02", mb: "CA.03", nb: "CA.04", nl: "CA.05", ns: "CA.07", on: "CA.08", pe: "CA.09",
  pei: "CA.09", qc: "CA.10", sk: "CA.11", nsw: "AU.02", qld: "AU.04", vic: "AU.07", tas: "AU.06",
};
const COUNTRY_NAMES: Record<string, string> = {
  uk: "GB", "great britain": "GB", britain: "GB", usa: "US", us: "US", america: "US", "united states of america": "US",
  uae: "AE", korea: "KR", holland: "NL", "czech republic": "CZ", turkey: "TR", turkiye: "TR", russia: "RU", "viet nam": "VN",
  deutschland: "DE", espana: "ES", italia: "IT", brasil: "BR", schweiz: "CH", suisse: "CH", svizzera: "CH", osterreich: "AT",
  nederland: "NL", belgie: "BE", belgique: "BE", danmark: "DK", sverige: "SE", norge: "NO", suomi: "FI", polska: "PL",
  "republic of ireland": "IE", "south korea": "KR", "republic of korea": "KR", "pr china": "CN", "mainland china": "CN",
};
/** Where a state's name always means the state. New York is the exception: half the state lives in the city. */
const STATES_FIRST = /^(US|CA|AU)\./;
const STATE_AND_CITY = "US.NY";
/**
 * Elsewhere, a region's name can also be a city somewhere else. One of the world's 2,000 largest
 * (300,000 people or so) is the one people mean: Manchester is also a parish of Jamaica. Below
 * that they mean the region: Goa is not the Goa in the Philippines.
 */
export const BIG_CITY = 2_000;
/** How many times further down the list a namesake has to be before nobody means it: Paris, Texas. */
const FAR_SMALLER = 10;
/** Close enough to be a part of, or next to. */
const NEAR_KM = 100;
/** Countries that are a city: naming one is naming the other. */
const CITY_STATES = new Set(["SG", "MC", "HK", "MO", "GI", "VA", "LU"]);

const NOISE = /\b(greater|metropolitan|metroplex|metro|area|region|urban|city of|et peripherie|region de|sar|hybrid|remote|onsite|on site|based)\b/g;
const PART_OF_TOWN = /\b(downtown|uptown|midtown|central|inner|north|south|east|west|northern|southern|eastern|western)\b/g;
/** Words that are somebody's town somewhere, but never in this field. */
const NOT_PLACES = new Set(["remote", "hybrid", "online", "virtual", "worldwide", "global", "international", "anywhere", "various", "home", "office", "europe", "asia", "africa", "north america", "south america", "latin america", "middle east", "emea", "apac", "earth"]);

const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

export function buildCityIndex(list: CityList): CityIndex {
  const cities: City[] = [];
  const byName = new Map<string, City[]>();
  const add = (key: string, city: City) => {
    const at = byName.get(key);
    if (!at) byName.set(key, [city]);
    else if (at[at.length - 1] !== city) at.push(city);
  };
  const zones = list.zones.split("\n");
  for (const line of list.cities.split("\n")) {
    const [name, aliases, country, region, lat, lon, zone] = line.split("\t");
    const city = { rank: cities.length, name, country, region, lat: Number(lat), lon: Number(lon), zone: zones[Number(zone)] };
    cities.push(city);
    add(normalizePlace(name), city);
    if (aliases) for (const alias of aliases.split(";")) add(alias, city);
  }

  const regions = new Map<string, Set<string>>();
  const regionNames = new Map<string, string>();
  const hint = (key: string, code: string) => {
    if (!regions.has(key)) regions.set(key, new Set());
    regions.get(key)!.add(code);
  };
  for (const line of list.regions.split("\n")) {
    const [code, name] = line.split("\t");
    regionNames.set(code, name);
    hint(normalizePlace(name), code);
    if (code.startsWith("US.")) hint(code.slice(3).toLowerCase(), code);
  }
  for (const [key, code] of Object.entries(REGION_ABBREVIATIONS)) hint(key, code);

  const countries = new Map<string, string>();
  const countryNames = new Map<string, string>();
  for (const line of list.countries.split("\n")) {
    const [code, name] = line.split("\t");
    countryNames.set(code, name);
    countries.set(code.toLowerCase(), code);
    countries.set(normalizePlace(name), code);
  }
  for (const [key, code] of Object.entries(COUNTRY_NAMES)) countries.set(key, code);

  return {
    cities,
    byName,
    regions,
    countries,
    regionName: (c) => regionNames.get(`${c.country}.${c.region}`) ?? null,
    countryName: (code) => countryNames.get(code) ?? code,
    read: new Map(),
  };
}

/** The part of the text that isn't the city: where that city has to be. */
type Where = { regions: Set<string>; country: string | null };
function whereOf(index: CityIndex, key: string): Where | null {
  const regions = index.regions.get(key);
  const country = index.countries.get(key) ?? index.countries.get(key.replace(/^the /, "")) ?? null;
  return regions || country ? { regions: regions ?? new Set(), country } : null;
}
/** 2 for the right region, 1 for the right country, 0 for neither. A state beats a country: "Salem, IN". */
function fits(city: City, where: Where): number {
  if (where.regions.has(regionOf(city))) return 2;
  return where.country === city.country ? 1 : 0;
}
const regionOf = (city: City) => `${city.country}.${city.region}`;
/** What people call a city that isn't its name: "NYC". */
export const isNickname = (key: string) => NICKNAMES.has(key);
/** Whether this only says where a city is, and isn't one: "Texas", "India". */
export const isWide = (index: CityIndex, key: string) => whereOf(index, key) !== null;
/** Whether a city is in the state or country these letters are, or begin: "tx", "te", "texas uni". */
export function inPlace(index: CityIndex, city: City, begun: string): boolean {
  const where = whereOf(index, begun);
  if (where && fits(city, where) > 0) return true;
  const country = normalizePlace(index.countryName(city.country));
  return country.startsWith(begun) || `${normalizePlace(index.regionName(city) ?? "")} ${country}`.startsWith(begun);
}
/** The countries a hint could mean: "IN" is India, or Indiana. */
const countriesOf = (where: Where) => new Set([...(where.country ? [where.country] : []), ...[...where.regions].map((r) => r.slice(0, 2))]);
const overlap = (a: Set<string>, b: Set<string>) => [...a].some((x) => b.has(x));

/** Everything called `key` that is where every hint says it is. */
const calledSo = (index: CityIndex, key: string, hints: Where[]) => (index.byName.get(key) ?? []).filter((city) => hints.every((h) => fits(city, h) > 0));

/**
 * The largest city called `key` that is where every hint says it is. A city really called that
 * beats one that used to be, or is abroad: Waterloo is not Austin, Harlem is not Haarlem.
 *
 * `whole` is the text `key` was found in: "Mecca Region" is a region, whatever "Mecca" is. `isState`
 * is for a name that follows a town we don't know: "Hamilton, New York" is the state.
 */
function pick(index: CityIndex, key: string, hints: Where[], whole = key, isState = false): City | null {
  if (NOT_PLACES.has(key)) return null;
  // The name is also a state, a region or a country, and nothing else says "city".
  const self = whereOf(index, key);
  const regions = [...(self?.regions ?? []), ...(whole === key ? [] : (whereOf(index, whole)?.regions ?? []))].filter((r) => hints.every((h) => h.regions.has(r) || countriesOf(h).has(r.slice(0, 2))));
  const states = regions.filter((r) => STATES_FIRST.test(r));
  let best: City | null = null;
  let bestScore = -1;
  for (const city of calledSo(index, key, hints)) {
    const region = regionOf(city);
    const real = normalizePlace(city.name) === key;
    if (!hints.some((h) => h.regions.has(region))) {
      if (states.length > 0 && (isState || region !== STATE_AND_CITY || !states.includes(region))) continue;
      if (regions.length > 0 && !regions.includes(region) && !(real && city.rank < BIG_CITY)) continue;
      if (self?.country && !(self.country === city.country && CITY_STATES.has(city.country))) continue;
    }
    const score = hints.reduce((n, h) => n + fits(city, h), 0) * 2 + (real ? 1 : 0);
    if (score > bestScore || (score === bestScore && best && city.rank < best.rank)) {
      best = city;
      bestScore = score;
    }
  }
  return best;
}

/** "ME 04101", "SW1A 1AA" after a place, and "75001" before one. A house number is left alone. */
function withoutPostcode(key: string): string {
  const words = key.replace(/^\d{4,6} (?=\p{L})/u, "").split(" ");
  // Word by word: one pattern for all of them takes forever on "1日1日1日…".
  while (words.length > 0 && /\d/.test(words[words.length - 1])) words.pop();
  return words.join(" ");
}
const plainly = (part: string) => squeeze(withoutPostcode(normalizePlace(part)).replace(NOISE, " "));

/** The names one part of the text might mean, most literal first. */
function readings(index: CityIndex, part: string): string[] {
  const whole = withoutPostcode(normalizePlace(part));
  const plain = plainly(part);
  const out = [whole, plain];
  // A state or a country says what it is. Read any looser, North Carolina is Carolina, Puerto Rico.
  if (!whereOf(index, whole) && !whereOf(index, plain)) {
    out.push(squeeze(plain.replace(PART_OF_TOWN, " ")));
    // "Raleigh-Durham-Chapel Hill", "NYC & SF": the first name leads, and only the first.
    const several = part.split(/[-–&+]| and | or /i);
    if (several.length > 1) out.push(several.map(plainly).find(Boolean) ?? "");
  }
  return [...new Set(out)].filter(Boolean);
}

function nicknamed(index: CityIndex, key: string): City | null {
  const [name, inside] = (NICKNAMES.get(key) ?? "").split(", ");
  return name ? pick(index, name, [whereOf(index, inside)!]) : null;
}

/** After a city, "LA" is Louisiana, but "Bay Area" is San Francisco's and not Somalia's Bay. */
function qualifier(index: CityIndex, key: string): Where | null {
  const where = whereOf(index, key);
  const known = where?.country || [...(where?.regions ?? [])].some((r) => STATES_FIRST.test(r));
  return known || !NICKNAMES.has(key) ? where : null;
}

/**
 * What `pick` found, weighed against text after it that isn't a state or a country we know.
 * If that text is a big city, it says which: "Cambridge, Boston". Or, when no namesake is near it,
 * it is the city itself ("elsewhere"): "Soho, London". Anything else might be the very words that
 * say which Cambridge, so a shared name is then no answer ("unsure"), unless every namesake is so
 * much smaller that nobody means it.
 */
function settle(index: CityIndex, city: City, key: string, hints: Where[], unread: string[]): City | "elsewhere" | "unsure" {
  if (unread.length === 0 || hints.some((h) => h.regions.has(regionOf(city)))) return city;
  const named = calledSo(index, key, hints);
  const marks = unread.flatMap((u) => nicknamed(index, u) ?? index.byName.get(u)?.[0] ?? []);
  const big = marks.filter((m) => m.rank < BIG_CITY);
  const beside = named.find((c) => big.some((m) => distanceKm(c, m) < NEAR_KM));
  if (beside) return beside;
  if (big.some((m) => m.rank < city.rank)) return "elsewhere";
  if (marks.some((m) => distanceKm(city, m) < NEAR_KM)) return city;
  const others = named.filter((c) => distanceKm(city, c) >= NEAR_KM);
  return others.every((c) => c.rank > city.rank * FAR_SMALLER) ? city : "unsure";
}

/** Reading a place costs little, but an account's places are read again for every page and search. */
const REMEMBERED = 20_000;
export function matchPlaceOnce(index: CityIndex, typed: string | null): City | null {
  if (!typed) return null;
  const known = index.read.get(typed);
  if (known !== undefined) return known;
  if (index.read.size >= REMEMBERED) index.read.clear();
  const city = matchPlace(index, typed);
  index.read.set(typed, city);
  return city;
}

export function matchPlace(index: CityIndex, typed: string | null | undefined): City | null {
  if (!typed || typed.length > MAX_TYPED) return null;
  // "London / New York" is two places and the first leads; "London, Ontario" is one.
  const parts = typed
    .split(/[;|/•·\n]|\s[-–—]\s/)
    .flatMap((place, group) => place.split(/[,()]/).map((text) => ({ text: text.trim(), group })))
    .filter((p) => p.text)
    .map((p) => ({ ...p, key: plainly(p.text) }))
    .map((p) => ({ ...p, where: qualifier(index, p.key) }));

  /** A town came first that we couldn't place, so a state's name after it is the state. */
  let unknown = false;
  for (let i = 0; i < parts.length; i++) {
    const later = parts.slice(i + 1);
    const here = later.filter((p) => p.group === parts[i].group);
    // "Austin - TX" and "India | Bengaluru" are written too, so a bare state or country counts from
    // the next place along, unless it is a city in its own right.
    const beyond = later.filter((p) => p.group !== parts[i].group && !pick(index, p.key, []));
    const hints = [...here, ...beyond].flatMap((p) => p.where ?? []);
    const unread = here.filter((p) => !p.where && p.key && !NOT_PLACES.has(p.key)).map((p) => p.key);
    // The last hint is the widest and the surest: "Bogotá, D.C., Colombia" is not in Washington.
    // What can't be in that country was misread; what can is still where the city has to be.
    const last = hints.at(-1);
    const possible = last ? hints.filter((h) => overlap(countriesOf(h), countriesOf(last))) : hints;
    const whole = withoutPostcode(normalizePlace(parts[i].text));

    for (const reading of readings(index, parts[i].text)) {
      const known = nicknamed(index, reading);
      if (known && hints.every((h) => fits(known, h))) return known;
      const found: [string, Where[]][] = [[reading, hints], [reading, possible]];
      // "Austin TX", "London UK": the last words say where.
      const words = reading.split(" ");
      for (let cut = 1; cut < words.length && !whereOf(index, reading); cut++) {
        const where = whereOf(index, words.slice(cut).join(" "));
        if (where) found.push([words.slice(0, cut).join(" "), [...hints, where]]);
      }
      // "Taipei City, Taiwan". Not in America, where Kansas City is not Kansas.
      if (reading.endsWith(" city") && last?.country && last.country !== "US") found.push([reading.slice(0, -5), hints]);
      for (const [key, inside] of found) {
        const city = pick(index, key, inside, whole, unknown);
        const answer = city && settle(index, city, key, inside, unread);
        if (answer === "unsure") return null;
        if (answer && answer !== "elsewhere") return answer;
      }
    }
    if (parts[i].key && !NOT_PLACES.has(parts[i].key) && !parts[i].where?.country) unknown = true;
  }
  return null;
}
