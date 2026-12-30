"use server";

import { parseInput } from "@/lib/action";
import { loadEarth, loadEarthPeople, searchEarth } from "@/lib/earth/earth-data";
import { earthFlyersInputSchema, earthPeopleInputSchema, earthSearchInputSchema } from "@/lib/earth/earth-input";
import { UserFacingError } from "@/lib/errors";
import { requireUserForSurface } from "@/lib/plan-guards";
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
