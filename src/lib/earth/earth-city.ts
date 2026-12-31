/**
 * Saying where someone lives, from the Earth's "No city yet" list, and taking it back.
 *
 * Only a city `matchPlace` can read is saved, in the words it was offered in, through the one
 * writer every profile edit uses. Refusals are returned rather than thrown: in production the
 * words of a thrown error never reach the browser.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { putLocationBack, updateContactForUser } from "@/lib/contact-writes";
import { cityIndex, grouped, loadEarth, yours } from "@/lib/earth/earth-data";
import type { CityBefore, CityOffers, CitySave, CityUndo } from "@/lib/earth/earth-types";
import { matchPlace, type City } from "@/lib/earth/match-place";
import { cityText, fullestCities, suggestCities } from "@/lib/earth/suggest-cities";

export const UNKNOWN_CITY = "Orbit doesn’t know that city. Try the nearest bigger one.";
const GONE = "That person is no longer here.";
const CHANGED = "Their city has changed since, so there’s nothing to undo.";

/** The cities `typed` could become; with nothing typed, the ones most of this account's people are in. */
export async function loadCityOffers(userId: string, typed: string): Promise<CityOffers> {
  const index = await cityIndex();
  const { places } = await grouped(userId, index);
  // A light may be an area. The city it is named after has the light's own number, and a town the same one below zero.
  const here = new Map<City, number>(
    places.flatMap((p) => p.towns ?? [p]).map((t) => [index.cities[t.id < 0 ? -1 - t.id : t.id], t.count])
  );
  return typed.trim() ? suggestCities(index, typed, here) : { cities: fullestCities(index, here), wide: false, named: false };
}

export async function saveCityFor(userId: string, contactId: string, typed: string): Promise<CitySave> {
  const [db, index] = await Promise.all([getDb(), cityIndex()]);
  const city = matchPlace(index, typed);
  const text = city && cityText(index, city);
  if (!text) return { ok: false, error: UNKNOWN_CITY };
  const [was] = await db
    .select({ location: contacts.location, sources: contacts.fieldSources })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), yours(userId)))
    .limit(1);
  if (!was) return { ok: false, error: GONE };
  // Nothing on screen needs a re-render: the answer carries the new Earth, and every page re-reads itself on arrival.
  await updateContactForUser(userId, contactId, { location: text }, { by: "user", skipRevalidate: true });
  return {
    ok: true,
    text,
    before: { location: was.location, stamp: was.sources?.location ?? null },
    earth: await loadEarth(userId, [contactId]),
  };
}

/** `text` is what was saved. If the profile says anything else by now, that newer edit stays. */
export async function undoCityFor(userId: string, contactId: string, text: string, before: CityBefore): Promise<CityUndo> {
  if (!(await putLocationBack(userId, contactId, text, before))) return { ok: false, error: CHANGED };
  return { ok: true, earth: await loadEarth(userId, [contactId]) };
}
