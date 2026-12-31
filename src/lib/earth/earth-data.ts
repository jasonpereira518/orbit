/**
 * The Earth's reads. Three, each bounded: the cities with their counts, one page of one city's
 * people, and a search by name. Sending everyone up front would be simpler and would weigh
 * megabytes on a large network, for people most visits never open.
 *
 * Nothing about where a contact lives leaves Orbit: places are matched here, against a list
 * that ships with the server.
 */
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, userSettings } from "@/db/schema";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { escapeLike } from "@/lib/contact-search-rank";
import { distanceKm } from "@/lib/earth/distance";
import { AREA_KM, groupPlaces, type Grouped } from "@/lib/earth/group-places";
import { EARTH_HITS, EARTH_PAGE, lightWith, type EarthData, type EarthFound, type EarthPeople } from "@/lib/earth/earth-types";
import { buildCityIndex, matchPlace, type CityIndex } from "@/lib/earth/match-place";
import { TOUR_EXAMPLE_SOURCE } from "@/lib/onboarding-examples/marker";

let list: Promise<CityIndex> | null = null;
/** 3 MB that only the Earth needs, so it is read the first time someone opens one. */
export function cityIndex(): Promise<CityIndex> {
  list ??= import("@/lib/earth/cities.json").then((m) => buildCityIndex(m.default));
  return list;
}

/** An account's own people, without the tour's examples. */
export const yours = (userId: string) =>
  and(eq(contacts.userId, userId), sql`${contacts.source} is distinct from ${TOUR_EXAMPLE_SOURCE}`);

const person = {
  id: contacts.id,
  name: contacts.fullName,
  title: contacts.title,
  company: contacts.company,
  typed: contacts.location,
  avatarUrl: clientAvatarUrlSql,
};

export async function grouped(userId: string, index: CityIndex): Promise<Grouped> {
  const db = await getDb();
  const rows = await db
    .select({ text: contacts.location, count: sql<number>`count(*)::int` })
    .from(contacts)
    .where(yours(userId))
    .groupBy(contacts.location);
  return groupPlaces(index, rows);
}

/** `flying` are the people whose stars go to their cities. Anyone who isn't this account's own is simply not found. */
export async function loadEarth(userId: string, flying: string[] = []): Promise<EarthData> {
  const [db, index] = await Promise.all([getDb(), cityIndex()]);
  const [{ places, unplaced }, [settings], flyers] = await Promise.all([
    grouped(userId, index),
    db.select({ career: userSettings.careerProfile }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1),
    flying.length === 0
      ? []
      : db
          .select({ id: contacts.id, typed: contacts.location })
          .from(contacts)
          .where(and(yours(userId), sql`${contacts.id} in (select jsonb_array_elements_text(${JSON.stringify(flying)}::jsonb)::uuid)`)),
  ]);
  const lightOf = new Map(places.flatMap((p) => (p.towns ?? [p]).flatMap((t) => t.typed.map((typed) => [typed, t.id] as const))));
  const typedBy = new Map(flyers.map((f) => [f.id, f.typed]));
  const home = matchPlace(index, settings?.career?.city ?? settings?.career?.profile?.location);
  return {
    places: places.map(({ typed: _, towns, ...p }) => ({ ...p, ...(towns && { towns: towns.map(({ typed: _, ...t }) => t) }) })),
    unplaced: unplaced.count,
    home: home && { lat: home.lat, lon: home.lon },
    homes: flying.map((id) => lightOf.get(typedBy.get(id) ?? "") ?? null),
  };
}

/** One page of the people under a light, closest first. `place` null is everyone with no city. */
export async function loadEarthPeople(userId: string, place: number | null, page: number): Promise<EarthPeople> {
  const [db, index] = await Promise.all([getDb(), cityIndex()]);
  const { places, unplaced } = await grouped(userId, index);
  // The spellings come from this account's own rows, never from the caller. One parameter however
  // many there are.
  const spelled = (typed: string[]): SQL =>
    sql`${contacts.location} in (select jsonb_array_elements_text(${JSON.stringify(typed)}::jsonb))`;
  const there = place === null ? or(isNull(contacts.location), spelled(unplaced.typed)) : spelled(lightWith(places, place)?.typed ?? []);
  const rows = await db
    .select(person)
    .from(contacts)
    .where(and(yours(userId), there))
    .orderBy(sql`${contacts.closeness} desc nulls last`, contacts.fullName, contacts.id)
    .limit(EARTH_PAGE + 1)
    .offset(page * EARTH_PAGE);
  return { people: rows.slice(0, EARTH_PAGE), more: rows.length > EARTH_PAGE };
}

/** People by name, and the light for a city by any name we can read. */
export async function searchEarth(userId: string, text: string): Promise<EarthFound> {
  const wanted = text.trim();
  if (!wanted) return { people: [], place: null };
  const [db, index] = await Promise.all([getDb(), cityIndex()]);
  const [{ places }, rows] = await Promise.all([
    grouped(userId, index),
    db
      .select(person)
      .from(contacts)
      .where(and(yours(userId), sql`${contacts.fullName} ilike ${`%${escapeLike(wanted)}%`}`))
      .orderBy(sql`${contacts.closeness} desc nulls last`, contacts.fullName, contacts.id)
      .limit(EARTH_HITS),
  ]);
  const placeOf = new Map(places.flatMap((p) => p.typed.map((t) => [t, p.id] as const)));
  const city = matchPlace(index, wanted);
  // The largest city leads an area, and a lower id is a larger city: the light it would join.
  const near = city ? places.filter((p) => distanceKm(p, city) < AREA_KM).map((p) => p.id) : [];
  return {
    people: rows.map((r) => ({ ...r, place: placeOf.get(r.typed ?? "") ?? null })),
    place: near.length > 0 ? Math.min(...near) : null,
  };
}
