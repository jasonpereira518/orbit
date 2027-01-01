/**
 * What the Earth is told: cities and counts first, then the people of one city at a time.
 *
 * It names people, so the first thing pinned is whose: one account never sees another's, whatever
 * id it asks for. The rest is that the numbers agree with each other (the count on a light is how
 * many people open under it, through every page) and that no call grows with the network.
 *
 * Run: npx tsx scripts/smoke-earth-data.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, userSettings } from "../src/db/schema";
import { findOnEarth, getEarth, getEarthPeople } from "../src/actions/earth";
import { MOST_FLYERS } from "../src/lib/earth/flight";
import { nextPeople } from "../src/lib/earth/earth-pages";
import { EARTH_PAGE, type EarthPerson } from "../src/lib/earth/earth-types";
import { loadEarth, loadEarthPeople, searchEarth } from "../src/lib/earth/earth-data";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { TOUR_EXAMPLE_SOURCE } from "../src/lib/onboarding-examples/marker";
import { startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { ensureUserSettings } from "../src/lib/user-settings";
import { run } from "./smoke/_env";

const ME = "smoke-earth-me";
const OTHER = "smoke-earth-other";
const NOBODY = "smoke-earth-nobody";
/** The account the actions answer for without Clerk keys. */
const DEMO = "demo-user";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
async function statements<T>(fn: () => Promise<T>): Promise<[T, number]> {
  startQueryCount();
  try {
    const value = await fn();
    return [value, stopQueryCount()];
  } catch (err) {
    stopQueryCount();
    throw err;
  }
}

async function reset() {
  const db = await getDb();
  for (const u of [ME, OTHER, NOBODY]) {
    await db.delete(contacts).where(eq(contacts.userId, u));
    await db.delete(userSettings).where(eq(userSettings.userId, u));
    await ensureUserSettings(u);
  }
  await db.delete(contacts).where(eq(contacts.userId, DEMO));
}
type Row = Partial<typeof contacts.$inferInsert> & { fullName: string };
async function add(userId: string, rows: Row[]) {
  const db = await getDb();
  await db.insert(contacts).values(rows.map((r) => ({ userId, ...r })));
}

run(async () => {
  await reset();
  const db = await getDb();
  await add(ME, [
    ...Array.from({ length: 34 }, (_, i) => ({ fullName: `Raleigh ${String(i).padStart(2, "0")}`, location: i % 2 ? "Chapel Hill, NC" : "Durham, North Carolina, United States", closeness: i })),
    { fullName: "Ada Austin", location: "Austin, TX", title: "Engineer", company: "Lone Star", closeness: 90 },
    { fullName: "Remy Remote", location: "Remote" },
    { fullName: "Nora Nowhere" },
    { fullName: "Blank Space", location: "   " },
    { fullName: "Tour Guide", location: "Paris, France", source: TOUR_EXAMPLE_SOURCE },
    { fullName: "100% Percy", location: "London, UK" },
  ]);
  await add(OTHER, [
    { fullName: "Secret Raleigh", location: "Chapel Hill, NC" },
    { fullName: "Secret Tokyo", location: "Tokyo, Japan" },
    { fullName: "Secret Nowhere" },
  ]);

  console.log("\nThe lights");
  const [earth, reads] = await statements(() => loadEarth(ME));
  const at = (name: string) => earth.places.find((p) => p.name === name);
  check("one light per area, fullest first", earth.places.map((p) => p.name).join() === "Durham area,Austin,London" || earth.places.map((p) => p.name).join() === "Durham area,London,Austin", earth.places.map((p) => p.name));
  check("with everyone in it", at("Durham area")?.count === 34, at("Durham area"));
  check("people with no city are counted", earth.unplaced === 3, earth.unplaced);
  check("the tour's example people are not yours", !earth.places.some((p) => p.name === "Paris"));
  check("nobody else's city shows", !earth.places.some((p) => p.name === "Tokyo"));
  check("what was typed stays on the server", !JSON.stringify(earth).includes("North Carolina, United States"));
  check("no lines without your own city", earth.home === null);
  check("in two reads", reads <= 2, reads);

  console.log("\nYour own city");
  const career = (careerProfile: typeof userSettings.$inferInsert["careerProfile"]) => db.update(userSettings).set({ careerProfile }).where(eq(userSettings.userId, ME));
  await career({ profile: { location: "Boston, MA" } });
  check("from your LinkedIn profile", Math.abs((await loadEarth(ME)).home!.lat - 42.36) < 0.1);
  await career({ city: "Chapel Hill, NC", profile: { location: "Boston, MA" } });
  check("the one in Settings wins", Math.abs((await loadEarth(ME)).home!.lat - 35.91) < 0.1);
  await career({ city: "somewhere nice" });
  check("one we can't place gives none", (await loadEarth(ME)).home === null);

  console.log("\nThe people under a light");
  const area = at("Durham area")!.id;
  const [first, peopleReads] = await statements(() => loadEarthPeople(ME, area, 0));
  check("a page at a time", first.people.length === EARTH_PAGE && first.more, { n: first.people.length, more: first.more });
  check("closest first", first.people[0].name === "Raleigh 33", first.people[0]);
  check("in two reads", peopleReads <= 2, peopleReads);
  const second = await loadEarthPeople(ME, area, 1);
  const names = [...first.people, ...second.people].map((p) => p.name);
  check("the pages add up to the count, nobody twice", !second.more && new Set(names).size === 34 && names.length === 34, names.length);
  const towns = at("Durham area")?.towns ?? [];
  check("up close, an area is its towns", towns.map((t) => `${t.name} ${t.count}`).sort().join() === "Chapel Hill 17,Durham 17" && towns.every((t) => t.zone === "America/New_York"), towns);
  const chapel = await loadEarthPeople(ME, towns.find((t) => t.name === "Chapel Hill")!.id, 0);
  check("each opens its own people and no others", chapel.people.length === 17 && !chapel.more && chapel.people.every((p) => Number(p.name.slice(-2)) % 2 === 1), chapel.people.map((p) => p.name));
  check("a town where you know nobody is empty", (await loadEarthPeople(ME, -1, 0)).people.length === 0);
  const theirs = await loadEarthPeople(OTHER, towns[0].id, 0);
  check("and the same town holds only the asker's own", theirs.people.every((p) => p.name.startsWith("Secret")), theirs.people.map((p) => p.name));
  const [ada] = (await loadEarthPeople(ME, at("Austin")!.id, 0)).people;
  check("each says who they are", ada.name === "Ada Austin" && ada.title === "Engineer" && ada.company === "Lone Star", ada);
  const none = await loadEarthPeople(ME, null, 0);
  check("the people with no city open too", none.people.map((p) => p.name).sort().join() === "Blank Space,Nora Nowhere,Remy Remote", none.people);
  check("…showing what is typed now", none.people.find((p) => p.name === "Remy Remote")?.typed === "Remote");
  check("a city where you know nobody is empty", (await loadEarthPeople(ME, 0, 0)).people.length === 0);
  const mine = JSON.stringify([earth, first, second, none, await loadEarthPeople(ME, (await loadEarth(OTHER)).places.find((p) => p.name === "Tokyo")!.id, 0)]);
  check("asking for another account's city finds nobody of theirs", !mine.includes("Secret"));

  console.log("\nMore of a list that changed since");
  {
    let on = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }) as EarthPerson);
    const read = async (page: number) => ({ people: on.slice(page * EARTH_PAGE, (page + 1) * EARTH_PAGE), more: on.length > (page + 1) * EARTH_PAGE });
    let seen = (await read(0)).people;
    const gone = new Set<string>();
    const press = async () => {
      const got = await nextPeople(read, seen, seen.filter((p) => !gone.has(p.id)).length);
      seen = [...seen, ...got.people];
      return got.more;
    };
    // Two given a city here, and one deleted somewhere this list never hears of.
    for (const id of ["3", "7"]) gone.add(id);
    on = on.filter((p) => !["3", "7", "11"].includes(p.id));
    let presses = 1;
    while ((await press()) && presses < 20) presses++;
    const missed = on.filter((p) => !seen.some((s) => s.id === p.id)).map((p) => p.id);
    check("the end is reached, and a press always brings someone", presses <= 4, { presses, seen: seen.length });
    check("nobody is listed twice", new Set(seen.map((p) => p.id)).size === seen.length);
    check("nobody is skipped for having been given a city", missed.length <= 1, missed);
    // Sixty of them, and the page after is one that has moved up: all of it is here already.
    const stuck = await nextPeople(read, on.slice(0, 60), 59);
    check("a page of people already here is passed over", stuck.people[0]?.id === on[60].id, stuck.people[0]);
  }

  console.log("\nWho lives where");
  const idsOf = async (userId: string) => new Map((await db.select({ id: contacts.id, name: contacts.fullName }).from(contacts).where(eq(contacts.userId, userId))).map((c) => [c.name, c.id]));
  const [ours, others] = [await idsOf(ME), await idsOf(OTHER)];
  const asked = ["Ada Austin", "Raleigh 01", "Remy Remote", "Tour Guide"].map((n) => ours.get(n)!);
  const [told, homeReads] = await statements(() => loadEarth(ME, [...asked, others.get("Secret Tokyo")!]));
  check("one answer for each person asked about, in order", told.homes.length === 5, told.homes);
  check("a city, or a town of an area", told.homes[0] === at("Austin")!.id && told.homes[1] === towns.find((t) => t.name === "Chapel Hill")!.id, told.homes);
  check("nothing for someone with no city", told.homes[2] === null);
  check("nor for the tour's example person", told.homes[3] === null);
  check("nor for someone else's contact, as if there were no such person", told.homes[4] === null);
  check("numbers only: what was typed stays on the server", told.homes.every((h) => h === null || Number.isInteger(h)));
  check("in three reads", homeReads <= 3, homeReads);
  check("asking about nobody costs nothing", (await statements(() => loadEarth(ME)))[1] <= 2 && (await loadEarth(ME)).homes.length === 0);
  const everyone = [...ours.values()];
  const homes = (await loadEarth(ME, everyone)).homes;
  const lights = new Map<number | null, number>();
  for (const h of homes) lights.set(h, (lights.get(h) ?? 0) + 1);
  check("asked about everyone, it adds up to the lights", lights.get(at("Austin")!.id) === 1 && towns.every((t) => lights.get(t.id) === t.count), [...lights]);

  console.log("\nSearch");
  const [ada1, findReads] = await statements(() => searchEarth(ME, "ada"));
  const findEarthPeople = async (who: string, text: string) => (await searchEarth(who, text)).people;
  check("finds a person and their light", ada1.people.length === 1 && ada1.people[0].place === at("Austin")!.id && ada1.place === null, ada1);
  check("in two reads", findReads <= 2, findReads);
  check("finds someone with no city", (await findEarthPeople(ME, "nora"))[0]?.place === null);
  check("eight at most", (await findEarthPeople(ME, "raleigh")).length === 8);
  check("a % is only a %", (await findEarthPeople(ME, "%")).map((p) => p.name).join() === "100% Percy");
  check("never anyone else's people", (await findEarthPeople(ME, "secret")).length === 0);
  check("the tour's example people don't come up", (await findEarthPeople(ME, "tour")).length === 0);
  const cityOf = async (text: string) => (await searchEarth(ME, text)).place;
  check("a city by any name the app reads elsewhere", (await cityOf("London, England, United Kingdom")) === at("London")!.id && (await cityOf("austin tx")) === at("Austin")!.id);
  check("a town inside an area finds the area", (await cityOf("Chapel Hill, NC")) === at("Durham area")!.id && (await cityOf("Raleigh")) === at("Durham area")!.id);
  check("a city where you know nobody finds nothing", (await cityOf("Tokyo")) === null);
  check("nor does the city of the tour's example person", (await cityOf("Paris")) === null);

  console.log("\nNobody yet");
  const empty = await loadEarth(NOBODY);
  check("an empty account is an empty Earth", empty.places.length === 0 && empty.unplaced === 0);
  check("and an empty list", (await loadEarthPeople(NOBODY, null, 0)).people.length === 0);

  console.log("\nThrough the door");
  await add(NOBODY, [{ fullName: "Li Wei", location: "Shanghai, China" }]);
  const biggest = (await loadEarth(NOBODY)).places[0];
  check("the largest city of all, number 0, is still a city", biggest.id === 0 && (await searchEarth(NOBODY, "li")).people[0].place === 0, biggest);
  await add(DEMO, [{ fullName: "Demo Dana", location: "Denver, CO" }]);
  const demo = await getEarth();
  check("the action answers for the signed-in account", demo.places.map((p) => p.name).join() === "Denver", demo);
  const [dana] = (await idsOf(DEMO)).values();
  check("and says where the people it is asked about live", (await getEarth([dana])).homes[0] === demo.places[0].id);
  check("so does a city", (await getEarthPeople(demo.places[0].id, 0)).people[0]?.name === "Demo Dana");
  check("so does search", (await findOnEarth("dana")).people[0]?.name === "Demo Dana");
  const refused = async (fn: () => Promise<unknown>) => fn().then(() => "answered", (e: Error) => e.message);
  for (const [label, fn] of [
    ["someone who isn't an id", () => getEarth(["1 or 1=1"])],
    ["a list of people that isn't a list", () => getEarth({ length: 1 } as never)],
    ["more people than fly", () => getEarth(Array.from({ length: MOST_FLYERS + 1 }, () => crypto.randomUUID()))],
    ["a city that isn't a number", () => getEarthPeople("1 or 1=1" as never, 0)],
    ["half a city", () => getEarthPeople(1.5, 0)],
    ["a page before the first", () => getEarthPeople(1, -1)],
    ["a page a mile down", () => getEarthPeople(1, 1e9)],
    ["a search that isn't text", () => findOnEarth({ $ne: "" } as never)],
    ["a very long search", () => findOnEarth("x".repeat(500))],
  ] as const) check(`refuses ${label}`, (await refused(fn)) === INVALID_INPUT_MESSAGE, await refused(fn));
  const nothing = await findOnEarth("  ");
  check("an empty search finds nobody", nothing.people.length === 0 && nothing.place === null);

  await reset();
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nThe Earth shows your people, and only yours.");
});
