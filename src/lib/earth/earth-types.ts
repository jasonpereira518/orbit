/** What crosses from the server to the Earth. Plain, so both sides can import it. */
import type { FieldStamp } from "@/lib/contact-fields";

/** People listed under a light at a time. */
export const EARTH_PAGE = 30;
/** People a search offers. */
export const EARTH_HITS = 8;

export type LatLon = { lat: number; lon: number };
/** What one light stands for: a city, or a town of an area once you are close enough to tell them apart. */
export type EarthSpotlight = LatLon & {
  id: number;
  name: string;
  count: number;
  /** Its time zone, as browsers know it. */
  zone: string;
};
export type EarthPlace = EarthSpotlight & {
  /** The cities inside an area, fullest first; one for a city on its own. */
  cities: string[];
  /** The same towns, each with its own light. Only an area has them. */
  towns?: EarthSpotlight[];
};
/** A light by its number, whichever kind it is. */
export function lightWith<T extends { id: number; towns?: { id: number }[] }>(places: T[], id: number | null): T | NonNullable<T["towns"]>[number] | undefined {
  if (id === null) return undefined;
  if (id >= 0) return places.find((p) => p.id === id);
  for (const p of places) for (const t of p.towns ?? []) if (t.id === id) return t;
}
/** The city, or the whole area, that a light is in: whose list to open for someone who lives there. */
export const placeWith = (places: EarthPlace[], id: number | null): EarthPlace | undefined =>
  id === null ? undefined : places.find((p) => p.id === id || p.towns?.some((t) => t.id === id));
export type EarthData = {
  places: EarthPlace[];
  /** How many people have no city we could find. */
  unplaced: number;
  /** Your own city, where the lines start. */
  home: LatLon | null;
  /** The light of each person asked about, in that order: their city's, or their town's inside an area. null for no city. */
  homes: (number | null)[];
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

/** A city to pick for someone. */
export type CityOffer = {
  name: string;
  /** "Texas, United States" */
  where: string;
  /** What is saved on their profile, and how it is asked for: "Austin, Texas". */
  text: string;
  /** How many of your people are there already. */
  here: number;
};
export type CityOffers = {
  cities: CityOffer[];
  /** What was typed is a state or a country, so none of these is chosen for you. */
  wide: boolean;
  /** The first is the city that was typed, and not one that only begins with it. */
  named: boolean;
};

/** What a profile said before a city was picked, and who had said it: what Undo puts back. */
export type CityBefore = { location: string | null; stamp: FieldStamp | null };
type Refused = { ok: false; error: string };
/** `earth` is the Earth with the change in it, and its `homes` is that one person's light. */
export type CitySaved = { ok: true; text: string; before: CityBefore; earth: EarthData };
export type CitySave = CitySaved | Refused;
export type CityUndo = { ok: true; earth: EarthData } | Refused;
