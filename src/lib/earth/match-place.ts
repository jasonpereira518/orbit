/**
 * From a typed place ("Greater Boston", "Austin TX", "Bengaluru, Karnataka, India") to a city.
 *
 * `contacts.location` is free text from a dozen sources, so this is a reading, not a lookup:
 * find the part that names a city, then let the rest of the text ("TX", "India") choose
 * between cities of that name. When the text names only a state or a country, or a city that
 * isn't where the text says it is, there is no answer. A light on the wrong city is worse than
 * a person listed under "no city yet".
 *
 * Pure, and server-only in practice: the city list it reads is 3 MB (`cities.json`, made by
 * `scripts/data/build-city-list.ts` from GeoNames).
 */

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
};
export type CityList = { cities: string; regions: string; countries: string };
export type CityIndex = {
  cities: City[];
  byName: Map<string, City[]>;
  /** Normalized region name or abbreviation, to "US.NC" keys. */
  regions: Map<string, Set<string>>;
  countries: Map<string, string>;
  regionName: (city: City) => string | null;
  countryName: (code: string) => string;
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

/** What people write for a city that no list has. Each points at a name that one does. */
const NICKNAMES: Record<string, string> = {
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
  "delhi ncr": "delhi, india",
  ncr: "delhi, india",
  "new delhi": "delhi, india",
  cdmx: "mexico city, mexico",
  madras: "chennai, india",
  "cologne bonn": "cologne, germany",
  "frankfurt rhine main": "frankfurt am main, germany",
};

/** States and provinces people abbreviate where GeoNames numbers them. US codes come from the list. */
const REGION_ABBREVIATIONS: Record<string, string> = {
  ab: "CA.01", bc: "CA.02", mb: "CA.03", nb: "CA.04", nl: "CA.05", ns: "CA.07", on: "CA.08", pe: "CA.09",
  pei: "CA.09", qc: "CA.10", sk: "CA.11", nsw: "AU.02", qld: "AU.04", vic: "AU.07", tas: "AU.06",
};
const COUNTRY_NAMES: Record<string, string> = {
  uk: "GB", "great britain": "GB", britain: "GB", usa: "US", us: "US", america: "US", "united states of america": "US",
  uae: "AE", korea: "KR", holland: "NL", "czech republic": "CZ", turkey: "TR", turkiye: "TR", russia: "RU", "viet nam": "VN",
};
/** Where a state's name on its own means the state. Elsewhere the city is the better-known one: Manchester is a parish of Jamaica. */
const STATES_FIRST = /^(US|CA|AU)\./;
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
  for (const line of list.cities.split("\n")) {
    const [name, aliases, country, region, lat, lon] = line.split("\t");
    const city = { rank: cities.length, name, country, region, lat: Number(lat), lon: Number(lon) };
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
  };
}

/** The part of the text that isn't the city: where that city has to be. */
type Where = { regions: Set<string>; country: string | null };
function whereOf(index: CityIndex, key: string): Where | null {
  const regions = index.regions.get(key);
  const country = index.countries.get(key) ?? null;
  return regions || country ? { regions: regions ?? new Set(), country } : null;
}
/** 2 for the right region, 1 for the right country, 0 for neither. A state beats a country: "Salem, IN". */
function fits(city: City, where: Where): number {
  if (where.regions.has(`${city.country}.${city.region}`)) return 2;
  return where.country === city.country ? 1 : 0;
}

/**
 * The largest city called `key` that is where every hint says it is. A city really called that
 * beats one that used to be, or is abroad: Waterloo is not Austin, Harlem is not Haarlem.
 */
function pick(index: CityIndex, key: string, hints: Where[]): City | null {
  const named = index.byName.get(key);
  if (!named || NOT_PLACES.has(key)) return null;
  // The name is also a state or a country, and nothing else says "city". New York the state holds
  // New York the city, so either reading lands there. Washington the state doesn't.
  const self = whereOf(index, key);
  const states = self ? [...self.regions].filter((r) => STATES_FIRST.test(r)) : [];
  let best: City | null = null;
  let bestScore = -1;
  for (const city of named) {
    const region = `${city.country}.${city.region}`;
    const fit = hints.map((hint) => fits(city, hint));
    if (fit.includes(0)) continue;
    if (!hints.some((h) => h.regions.has(region))) {
      if (states.length > 0 && !states.includes(region)) continue;
      if (self?.country && !(self.country === city.country && CITY_STATES.has(city.country))) continue;
    }
    const score = fit.reduce((n, f) => n + f, 0) * 2 + (normalizePlace(city.name) === key ? 1 : 0);
    if (score > bestScore || (score === bestScore && best && city.rank < best.rank)) {
      best = city;
      bestScore = score;
    }
  }
  return best;
}

/** The names one part of the text might mean, most literal first. */
function readings(part: string): string[] {
  const whole = normalizePlace(part);
  const plain = squeeze(whole.replace(NOISE, " "));
  const out = [whole, plain, squeeze(plain.replace(PART_OF_TOWN, " "))];
  // "Raleigh-Durham-Chapel Hill", "NYC & SF": the first name leads, and only the first.
  const several = part.split(/[-–&+]| and | or /i);
  if (several.length > 1) out.push(several.map((p) => squeeze(normalizePlace(p).replace(NOISE, " "))).find(Boolean) ?? "");
  return [...new Set(out)].filter(Boolean);
}

export function matchPlace(index: CityIndex, typed: string | null | undefined): City | null {
  if (!typed || typed.length > MAX_TYPED) return null;
  const parts = typed.split(/[,;|/()•·\n]|\s[-–—]\s/).map((p) => p.trim()).filter(Boolean);

  for (let i = 0; i < parts.length; i++) {
    const hints: Where[] = [];
    for (let j = i + 1; j < parts.length; j++) {
      const where = whereOf(index, squeeze(normalizePlace(parts[j]).replace(NOISE, " ")));
      if (where) hints.push(where);
    }
    for (const reading of readings(parts[i])) {
      const [name, inside] = (NICKNAMES[reading] ?? "").split(", ");
      const known = name && pick(index, name, [whereOf(index, inside)!]);
      if (known && hints.every((h) => fits(known, h))) return known;
      // The last hint is the widest and the surest: "Bogotá, D.C., Colombia" is not in Washington.
      const city = pick(index, reading, hints) ?? (hints.length > 1 ? pick(index, reading, hints.slice(-1)) : null);
      if (city) return city;
      // "Austin TX", "London UK": the last words say where.
      const words = reading.split(" ");
      for (let cut = 1; cut < words.length; cut++) {
        const where = whereOf(index, words.slice(cut).join(" "));
        const inside = where && pick(index, words.slice(0, cut).join(" "), [...hints, where]);
        if (inside) return inside;
      }
    }
  }
  return null;
}
