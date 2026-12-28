/** What crosses from the server to the Earth. Plain, so both sides can import it. */

/** People listed under a light at a time. */
export const EARTH_PAGE = 30;
/** People a search offers. */
export const EARTH_HITS = 8;

export type LatLon = { lat: number; lon: number };
export type EarthPlace = LatLon & {
  id: number;
  name: string;
  /** The cities inside an area, fullest first; one for a city on its own. */
  cities: string[];
  count: number;
};
export type EarthData = {
  places: EarthPlace[];
  /** How many people have no city we could find. */
  unplaced: number;
  /** Your own city, where the lines start. */
  home: LatLon | null;
};
export type EarthPerson = {
  id: string;
  name: string;
  title: string | null;
  company: string | null;
  /** The place as it is stored, for the people it gave no city. */
  typed: string | null;
  avatarUrl: string | null;
};
export type EarthPeople = { people: EarthPerson[]; more: boolean };
/** A person found by name, and the light they are under. */
export type EarthHit = EarthPerson & { place: number | null };
export type EarthFound = {
  people: EarthHit[];
  /** The light for what was typed, when it reads as a city: "NYC", "Bombay", "Austin TX". */
  place: number | null;
};
