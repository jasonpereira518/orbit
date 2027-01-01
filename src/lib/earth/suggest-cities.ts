/**
 * The cities to offer while someone types where a person lives.
 *
 * `matchPlace` reads a finished place and says nothing when it isn't sure. This is the other half:
 * a few letters, and the cities they might become. What is picked is saved as text on the
 * person's profile, so a city is only offered under words that `matchPlace` reads back as that
 * same city. Otherwise picking one would light another.
 */
import type { CityOffer, CityOffers } from "@/lib/earth/earth-types";
import { BIG_CITY, inPlace, isNickname, isWide, matchPlaceOnce, normalizePlace, type City, type CityIndex } from "@/lib/earth/match-place";

export const CITY_OFFERS = 5;
export const FULLEST = 4;
const MAX_TYPED = 120;
/** From this many letters, a city's other names count too: "Bombay", "München". Fewer find too much. */
const OTHER_NAMES_FROM = 4;
/** And weigh less than its own: "San Fr" is San Francisco before "San Francisco de Quito". */
const OTHER_NAME = 8;
/** Where people say the state, and leave the country out. */
const BY_STATE = new Set(["US", "CA", "AU"]);

/** What to save for a city: the shortest of the usual ways to write it that reads back as it. null if none does. */
export function cityText(index: CityIndex, city: City): string | null {
  const country = index.countryName(city.country);
  const region = index.regionName(city);
  const written = [
    city.name === country ? city.name : null,
    region && BY_STATE.has(city.country) ? `${city.name}, ${region}` : `${city.name}, ${country}`,
    region && `${city.name}, ${region}, ${country}`,
  ];
  return written.find((text) => text && matchPlaceOnce(index, text) === city) ?? null;
}

type Here = ReadonlyMap<City, number>;
function offer(index: CityIndex, city: City, here: Here): CityOffer | null {
  const text = cityText(index, city);
  if (!text) return null;
  const around = [index.regionName(city), index.countryName(city.country)];
  return { name: city.name, where: around.filter((w) => w && w !== city.name).join(", "), text, here: here.get(city) ?? 0 };
}
function offers(index: CityIndex, cities: City[], here: Here, most: number): CityOffer[] {
  const out: CityOffer[] = [];
  for (const city of cities) {
    const one = out.length < most ? offer(index, city, here) : null;
    if (one && !out.some((o) => o.text === one.text)) out.push(one);
  }
  return out;
}

/** `here` is how many of this account's people are in each city. */
export function suggestCities(index: CityIndex, typed: string, here: Here): CityOffers {
  const key = typed.length > MAX_TYPED ? "" : normalizePlace(typed);
  if (!key) return { cities: [], wide: false, named: false };

  // "austin, te" says where after the comma, and "austin te" may.
  const [first, ...rest] = typed.split(/[,()]/).map(normalizePlace);
  const inside = rest.filter(Boolean).join(" ");
  const words = key.split(" ");
  const said = inside ? [] : words.slice(1).map((_, i) => ({ name: words.slice(0, i + 1).join(" "), inside: words.slice(i + 1).join(" ") }));

  /** Each city, and how far down its size puts it. */
  const found = new Map<City, number>();
  const add = (city: City, own: boolean) => found.set(city, Math.min(found.get(city) ?? Infinity, city.rank * (own ? 1 : OTHER_NAME)));
  const exact = new Set<City>();
  const name = inside ? first : key;
  if (name)
    for (const [called, cities] of index.byName) {
      if (!called.startsWith(name)) continue;
      for (const city of cities) {
        const own = normalizePlace(city.name) === called;
        if (!own && called !== name && name.length < OTHER_NAMES_FROM) continue;
        if (inside && !inPlace(index, city, inside)) continue;
        add(city, own);
        if (own && called === name) exact.add(city);
      }
    }
  for (const s of said) for (const city of index.byName.get(s.name) ?? []) if (inPlace(index, city, s.inside)) add(city, true);

  const known = (city: City) => Number(here.has(city));
  const inOrder = [...found].sort(([a, n], [b, m]) => known(b) - known(a) || n - m).map(([city]) => city);
  const read = matchPlaceOnce(index, typed);
  // The city it reads as, once enough is typed to say so. "Bar" is a town, but it may become Barcelona.
  const sure = read && (inside ? inPlace(index, read, inside) : isNickname(key) || read.rank < BIG_CITY || said.some((s) => inPlace(index, read, s.inside)));
  if (read && (sure || found.size === 0)) inOrder.unshift(read);
  // Three letters are still a beginning, but "Porto" is not Porto Alegre. One you know people in is the one you mean.
  else if (read && exact.has(read) && key.length >= OTHER_NAMES_FROM) inOrder.unshift(inOrder.find((c) => exact.has(c) && here.has(c)) ?? read);

  const cities = offers(index, inOrder, here, CITY_OFFERS);
  // A town called just that is always there, however many larger ones only begin with it.
  const [namesake] = offers(index, [...exact].sort((a, b) => a.rank - b.rank), here, 1);
  if (namesake && !cities.some((c) => c.text === namesake.text)) cities.splice(CITY_OFFERS - 1, 1, namesake);

  // "Texas, USA" is as much a state as "Texas", and there is a Texas City in it.
  const parts = [first, ...rest].filter(Boolean);
  const wide = !read && (isWide(index, key) || parts.every((p) => isWide(index, p)) || said.some((s) => isWide(index, s.name) && isWide(index, s.inside)));
  return { cities, wide, named: read !== null && cities[0]?.text === cityText(index, read) };
}

/** Where most of an account's people are: offered before anything is typed. */
export function fullestCities(index: CityIndex, here: Here): CityOffer[] {
  return offers(index, [...here].sort(([a, n], [b, m]) => m - n || a.rank - b.rank).map(([city]) => city), here, FULLEST);
}
