/**
 * Saying where someone lives, from the Earth's "No city yet" list, and taking it back.
 *
 * It writes to a real profile, so what is pinned is: only the caller's own people, only a real
 * city, marked as said by them so no later import talks over it, and an Undo that puts back
 * exactly what was there, including who had written it, and never over a newer edit.
 *
 * Run: npx tsx scripts/smoke-earth-city.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import { findCities, getEarth, saveCity, undoCity } from "../src/actions/earth";
import { getDb } from "../src/db";
import { contacts } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import type { FieldSources } from "../src/lib/contact-fields";
import { putLocationBack, updateContactForUser } from "../src/lib/contact-writes";
import { TOUR_EXAMPLE_SOURCE } from "../src/lib/onboarding-examples/marker";
import { ensureUserSettings } from "../src/lib/user-settings";
import { run } from "./smoke/_env";

/** The account the actions answer for without Clerk keys. */
const ME = "demo-user";
const OTHER = "smoke-earth-city-other";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
/** What the person is told. In production the words of anything thrown never reach a browser, so these are answers. */
const said = async (fn: () => Promise<unknown>) => {
  const answer = (await fn().catch((e: Error) => ({ error: `thrown: ${e.message}` }))) as { error?: string };
  return answer.error ?? "answered";
};
async function done<T extends { ok: boolean }>(asked: Promise<T>) {
  const answer = await asked;
  if (!answer.ok) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return answer as Extract<T, { ok: true }>;
}

run(async () => {
  const db = await getDb();
  const clear = async () => {
    for (const u of [ME, OTHER]) await db.delete(contacts).where(eq(contacts.userId, u));
  };
  await clear();
  for (const u of [ME, OTHER]) await ensureUserSettings(u);
  const add = async (row: Partial<typeof contacts.$inferInsert> & { fullName: string }, userId = ME) =>
    (await db.insert(contacts).values({ userId, ...row }).returning())[0].id;
  const now = async (id: string) =>
    (await db.select({ location: contacts.location, sources: contacts.fieldSources, stale: contacts.embeddingStaleAt, name: contacts.fullName }).from(contacts).where(eq(contacts.id, id)))[0];

  const FROM_EXPORT: FieldSources = {
    location: { s: "linkedin_export", at: "2026-05-01T00:00:00.000Z" },
    title: { s: "linkedin_export", at: "2026-05-01T00:00:00.000Z" },
  };
  const remy = await add({ fullName: "Remy Remote", location: "Remote", title: "Engineer", fieldSources: FROM_EXPORT });
  const nora = await add({ fullName: "Nora Nowhere" });
  await add({ fullName: "Ada Austin", location: "Austin, TX" });
  await add({ fullName: "Bo Austin", location: "Austin, Texas" });
  await add({ fullName: "Dee Durham", location: "Durham, NC" });
  const tour = await add({ fullName: "Tour Guide", source: TOUR_EXAMPLE_SOURCE });
  const theirs = await add({ fullName: "Secret Person", location: "Remote" }, OTHER);
  await add({ fullName: "Secret Tokyo", location: "Tokyo, Japan" }, OTHER);

  console.log("\nCities to pick");
  const full = await findCities("");
  check("your fullest, before anything is typed", full.cities.map((c) => `${c.name} ${c.here}`).join() === "Austin 2,Durham 1", full);
  const aus = await findCities("aus");
  check("then what is typed, with who is there", aus.cities[0].text === "Austin, Texas" && aus.cities[0].here === 2, aus.cities[0]);
  check("nobody else's people are counted", (await findCities("tokyo")).cities[0].here === 0);

  console.log("\nSaved");
  const saved = await done(saveCity(remy, "austin tx"));
  const after = await now(remy);
  check("written the usual way, however it was typed", saved.text === "Austin, Texas" && after.location === "Austin, Texas", after.location);
  check("as said by you", after.sources?.location?.s === "user" && after.sources.title?.s === "linkedin_export", after.sources);
  check("a later import doesn't talk over it", await (async () => {
    await updateContactForUser(ME, remy, { location: "Boston, MA" }, { by: "linkedin_export", skipRevalidate: true });
    return (await now(remy)).location === "Austin, Texas";
  })());
  const austin = saved.earth.places.find((p) => p.name === "Austin");
  check("their light has one more person", austin?.count === 3 && saved.earth.homes[0] === austin.id, saved.earth);
  check("and one fewer has no city", saved.earth.unplaced === 1, saved.earth.unplaced);
  check("they can be asked about in chat with it", after.stale !== null);
  const alone = await done(saveCity(nora, "Lisbon, Portugal"));
  check("a first person lights a new city", alone.earth.places.some((p) => p.name === "Lisbon" && p.count === 1) && alone.earth.unplaced === 0, alone.earth.places);

  console.log("\nUndone");
  const back = (await done(undoCity(remy, saved.text, saved.before))).earth;
  const undone = await now(remy);
  check("what was typed before is back", undone.location === "Remote", undone.location);
  check("and whoever wrote it", isDeepStrictEqual(undone.sources, FROM_EXPORT), undone.sources);
  check("so an import may improve on it again", await (async () => {
    await updateContactForUser(ME, remy, { location: "Boston, MA" }, { by: "linkedin_export", skipRevalidate: true });
    const free = (await now(remy)).location === "Boston, MA";
    await db.update(contacts).set({ location: "Remote", fieldSources: FROM_EXPORT }).where(eq(contacts.id, remy));
    return free;
  })());
  check("the light has one fewer again", back.places.find((p) => p.name === "Austin")?.count === 2 && back.unplaced === 1, back);
  await done(undoCity(nora, alone.text, alone.before));
  const blank = await now(nora);
  check("someone who had nothing has nothing", blank.location === null && blank.sources?.location === undefined, blank);

  console.log("\nChanged since");
  const again = await done(saveCity(remy, "Austin, Texas"));
  await updateContactForUser(ME, remy, { location: "Denver, Colorado" }, { by: "user", skipRevalidate: true });
  // An import may bring a whole paragraph, which no one can type here but Undo has to put back.
  const essay = `Remote, ${"and sometimes elsewhere ".repeat(60)}`.trim();
  const wordy = await add({ fullName: "Wes Long", location: essay });
  const short = await done(saveCity(wordy, "Austin, Texas"));
  check("however long it was", (await said(() => undoCity(wordy, short.text, short.before))) === "answered" && (await now(wordy)).location === essay);
  await db.delete(contacts).where(eq(contacts.id, wordy));
  const late = await said(() => undoCity(remy, again.text, again.before));
  check("a newer edit is left alone", (await now(remy)).location === "Denver, Colorado" && late === "Their city has changed since, so there’s nothing to undo.", late);
  await done(undoCity(remy, "Denver, Colorado", again.before));
  const twice = await said(() => undoCity(remy, "Denver, Colorado", again.before));
  check("a second press changes nothing", (await now(remy)).location === "Remote" && twice !== "answered", twice);

  console.log("\nNot a city");
  const unknown = "Orbit doesn’t know that city. Try the nearest bigger one.";
  for (const text of ["Texas", "India", "Remote", "zzzz", "   ", "Earth", "everywhere, really"]) {
    const answer = await said(() => saveCity(remy, text));
    check(`${JSON.stringify(text)} saves nothing`, answer === unknown && (await now(remy)).location === "Remote", answer);
  }

  console.log("\nOnly your own people");
  const secret = JSON.stringify(await now(theirs));
  const gone = "That person is no longer here.";
  check("not someone else's", (await said(() => saveCity(theirs, "Austin, Texas"))) === gone && JSON.stringify(await now(theirs)) === secret);
  check("nor through Undo", (await said(() => undoCity(theirs, "Remote", { location: "Paris, France", stamp: null }))) !== "answered" && JSON.stringify(await now(theirs)) === secret);
  check("nor through the writer itself", !(await putLocationBack(ME, theirs, "Remote", { location: null, stamp: null })) && JSON.stringify(await now(theirs)) === secret);
  check("nor somebody who isn't there", (await said(() => saveCity(crypto.randomUUID(), "Austin, Texas"))) === gone);
  check("nor the tour's example person", (await said(() => saveCity(tour, "Austin, Texas"))) === gone && (await now(tour)).location === null);

  console.log("\nThrough the door");
  const was = { location: null, stamp: null };
  for (const [label, fn] of [
    ["a person that isn't an id", () => saveCity("1 or 1=1", "Austin, Texas")],
    ["a city that isn't text", () => saveCity(remy, { $ne: "" } as never)],
    ["a very long city", () => saveCity(remy, "x".repeat(500))],
    ["an undo that says nothing", () => undoCity(remy, "Remote", undefined as never)],
    ["an undo with something else in it", () => undoCity(remy, "Remote", { ...was, fullName: "Mallory" } as never)],
    ["an undo from nobody we know", () => undoCity(remy, "Remote", { location: "x", stamp: { s: "root", at: "2026-01-01T00:00:00.000Z" } } as never)],
    ["an undo from no real time", () => undoCity(remy, "Remote", { location: "x", stamp: { s: "user", at: "yesterday" } } as never)],
    ["an undo with a very long city", () => undoCity(remy, "Remote", { location: "x".repeat(5_000), stamp: null })],
  ] as const) {
    const answer = await said(fn);
    check(`refuses ${label}`, answer === INVALID_INPUT_MESSAGE, answer);
  }
  for (const [label, fn] of [
    ["a search that isn't text", () => findCities(7 as never)],
    ["a very long search", () => findCities("x".repeat(500))],
  ] as const) check(`refuses ${label}`, (await said(fn)) === `thrown: ${INVALID_INPUT_MESSAGE}`, await said(fn));
  const mine = await now(remy);
  check("and none of that touched them", mine.location === "Remote" && mine.name === "Remy Remote", mine);
  check("the Earth still adds up", (await getEarth()).unplaced === 2, (await getEarth()).unplaced);
  check("nothing of anyone else's changed", (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, OTHER), eq(contacts.location, "Remote")))).length === 1);

  await clear();
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nA city you add is theirs, and yours to take back.");
});
