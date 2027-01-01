"use server";

import { parseInput } from "@/lib/action";
import { loadCityOffers, saveCityFor, undoCityFor } from "@/lib/earth/earth-city";
import { loadEarth, loadEarthPeople, searchEarth } from "@/lib/earth/earth-data";
import {
  earthCityInputSchema,
  earthCityUndoInputSchema,
  earthFlyersInputSchema,
  earthPeopleInputSchema,
  earthSearchInputSchema,
} from "@/lib/earth/earth-input";
import type { CityBefore } from "@/lib/earth/earth-types";
import { UserFacingError } from "@/lib/errors";
import { requirePageUser, requireUserForSurface } from "@/lib/plan-guards";
import { traced } from "@/lib/perf-trace";

/**
 * Every city where the caller knows someone, and which of them each of these people of theirs is in.
 * The Earth is the Constellation's second view, so it shares its door.
 */
export async function getEarth(flying: string[] = []) {
  const parsed = parseInput(earthFlyersInputSchema, flying, "earth.getEarth");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireUserForSurface("page.graph");
  return traced("earth.load", () => loadEarth(userId, parsed.value), { userId });
}

/** One page of the people under a light; `place` null is everyone with no city yet. */
export async function getEarthPeople(place: number | null, page: number) {
  const parsed = parseInput(earthPeopleInputSchema, { place, page }, "earth.getEarthPeople");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireUserForSurface("page.graph");
  return traced("earth.people", () => loadEarthPeople(userId, parsed.value.place, parsed.value.page), { userId });
}

/** Up to eight of the caller's people by name, each with the light they are under, and a city's light by any of its names. */
export async function findOnEarth(text: string) {
  const parsed = parseInput(earthSearchInputSchema, text, "earth.findOnEarth");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireUserForSurface("page.graph");
  return traced("earth.find", () => searchEarth(userId, parsed.value), { userId });
}

/** Cities to pick for someone: what `text` could become, or the caller's four fullest when it is empty. */
export async function findCities(text: string) {
  const parsed = parseInput(earthSearchInputSchema, text, "earth.findCities");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireUserForSurface("page.graph");
  return traced("earth.cities", () => loadCityOffers(userId, parsed.value), { userId });
}

/** Saves where one of the caller's people lives. A state, a country or a word that isn't a city saves nothing. */
export async function saveCity(contactId: string, text: string) {
  const parsed = parseInput(earthCityInputSchema, { contactId, text }, "earth.saveCity");
  if (!parsed.ok) return parsed;
  const userId = await requireUserForSurface("page.graph");
  // Editing a profile, so it answers to the same plan rule as the profile's own page.
  await requirePageUser("page.contacts");
  return traced("earth.saveCity", () => saveCityFor(userId, parsed.value.contactId, parsed.value.text), { userId });
}

/** Takes back `saveCity`: `text` is what it saved and `before` what it said was there. */
export async function undoCity(contactId: string, text: string, before: CityBefore) {
  const parsed = parseInput(earthCityUndoInputSchema, { contactId, text, before }, "earth.undoCity");
  if (!parsed.ok) return parsed;
  const userId = await requireUserForSurface("page.graph");
  return traced("earth.undoCity", () => undoCityFor(userId, parsed.value.contactId, parsed.value.text, parsed.value.before), { userId });
}
