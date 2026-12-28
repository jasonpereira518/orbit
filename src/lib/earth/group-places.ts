/**
 * From what an account's people typed to the lights on its Earth.
 *
 * Towns close together share one light, named after the largest: at globe scale Raleigh, Durham
 * and Chapel Hill are one dot, and three stacked dots can't be tapped. It is decided by real
 * distance, never by what overlaps on screen, or the counts would change as you zoom.
 */
import { matchPlace, type City, type CityIndex } from "@/lib/earth/match-place";

export const AREA_KM = 75;

export type PlaceRow = { text: string | null; count: number };
export type Place = {
  /** The largest city's rank in the list: stable for as long as the list is. */
  id: number;
  name: string;
  /** The cities people here actually typed, fullest first. */
  cities: string[];
  count: number;
  lat: number;
  lon: number;
  /** Every spelling that led here, exactly as stored: how to find the people again. */
  typed: string[];
};
export type Grouped = { places: Place[]; unplaced: { count: number; typed: string[] } };

const RAD = Math.PI / 180;
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function groupPlaces(index: CityIndex, rows: PlaceRow[]): Grouped {
  const found = new Map<City, { count: number; typed: string[] }>();
  const unplaced: Grouped["unplaced"] = { count: 0, typed: [] };
  for (const { text, count } of rows) {
    const city = matchPlace(index, text);
    if (!city) {
      unplaced.count += count;
      // Two spellings of nothing are still both needed to find those people again.
      if (text !== null) unplaced.typed.push(text);
      continue;
    }
    const at = found.get(city) ?? { count: 0, typed: [] };
    at.count += count;
    at.typed.push(text!);
    found.set(city, at);
  }

  // Largest city first, so it leads its area whatever order the rows came in.
  const areas: { lead: City; members: [City, { count: number; typed: string[] }][] }[] = [];
  for (const member of [...found].sort(([a], [b]) => a.rank - b.rank)) {
    const area = areas.find((a) => distanceKm(a.lead, member[0]) < AREA_KM);
    if (area) area.members.push(member);
    else areas.push({ lead: member[0], members: [member] });
  }

  const places = areas.map(({ lead, members }) => {
    const byCount = [...members].sort(([a, m], [b, n]) => n.count - m.count || a.rank - b.rank);
    return {
      lead,
      id: lead.rank,
      name: members.length > 1 ? `${lead.name} area` : lead.name,
      cities: [...new Set(byCount.map(([c]) => c.name))],
      count: members.reduce((n, [, m]) => n + m.count, 0),
      lat: lead.lat,
      lon: lead.lon,
      typed: byCount.flatMap(([, m]) => [...m.typed].sort()),
    };
  });
  places.sort((a, b) => b.count - a.count || a.id - b.id);

  const shared = new Map<string, number>();
  for (const p of places) shared.set(p.name, (shared.get(p.name) ?? 0) + 1);
  return {
    places: places.map(({ lead, ...p }) => ({
      ...p,
      name: shared.get(p.name)! > 1 ? `${p.name}, ${index.regionName(lead) ?? index.countryName(lead.country)}` : p.name,
    })),
    unplaced,
  };
}
