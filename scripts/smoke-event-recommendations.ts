/**
 * The Events page's Recommended tab, run against a real database.
 *
 * It used to assert only the shape of a hand-built object, while the real reader hard-coded
 * `city: null` (so the city filter never matched), dismissed nothing for good (a hidden
 * suggestion came back on reload) and said "coming soon" for a released feature. This pins:
 *
 * - only this account's future, open event finds are listed, with the venue and the city
 *   Radar searched;
 * - a dismissal is stored (gone after a reload, and gone from Radar), and Undo brings it back;
 * - Undo touches only this account's dismissed event finds;
 * - the status the empty state reads: Radar on or off, and the city it searches.
 *
 * Run: npx tsx scripts/smoke-event-recommendations.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { radarOpportunities, userSettings } from "../src/db/schema";
import {
  dismissRecommendedEventForUser,
  getRecommendedEventsStatus,
  getRecommendedUpcomingEvents,
  restoreRecommendedEventForUser,
} from "../src/lib/events/recommendations";

const USER = "smoke-event-recs";
const OTHER = "smoke-event-recs-other";
const DAY = 86_400_000;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function cleanup() {
  const db = await getDb();
  await db.delete(radarOpportunities).where(inArray(radarOpportunities.userId, [USER, OTHER]));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
}

function eventFind(userId: string, n: string, startsAt: Date, extra: Partial<typeof radarOpportunities.$inferInsert> = {}) {
  const url = `https://lu.ma/smoke-${userId}-${n}`;
  return {
    userId,
    kind: "event",
    title: `Smoke meetup ${n}`,
    url,
    why: "Fits your goal of meeting founders",
    startsAt,
    expiresAt: startsAt,
    evidence: [{ url, label: "At Durham Startup Hub", signal: "event_near_you", city: "Durham, NC" }],
    dedupeKey: `event:${url}`,
    ...extra,
  } as typeof radarOpportunities.$inferInsert;
}

run(async () => {
  await cleanup();
  const db = await getDb();
  const now = new Date();

  console.log("Status: what the empty state reads");
  await db.insert(userSettings).values({ userId: USER });
  let status = await getRecommendedEventsStatus(USER);
  check("Radar off and no city before setup", !status.radarOn && status.city === null, JSON.stringify(status));
  await db
    .update(userSettings)
    .set({ radarEnabledAt: now, careerProfile: { city: "Durham, NC" } as never })
    .where(eq(userSettings.userId, USER));
  status = await getRecommendedEventsStatus(USER);
  check("Radar on, and the city it searches", status.radarOn && status.city === "Durham, NC", JSON.stringify(status));
  await db.update(userSettings).set({ radarPaused: 1 }).where(eq(userSettings.userId, USER));
  check("a paused Radar reads as off", !(await getRecommendedEventsStatus(USER)).radarOn);
  await db.update(userSettings).set({ radarPaused: 0 }).where(eq(userSettings.userId, USER));

  console.log("\nOnly this account's open, future event finds");
  const [soon, later] = await db
    .insert(radarOpportunities)
    .values([
      eventFind(USER, "soon", new Date(now.getTime() + 2 * DAY)),
      eventFind(USER, "later", new Date(now.getTime() + 9 * DAY)),
      eventFind(USER, "past", new Date(now.getTime() - DAY)),
      eventFind(USER, "saved", new Date(now.getTime() + 3 * DAY), { status: "saved" }),
      eventFind(USER, "program", new Date(now.getTime() + 3 * DAY), { kind: "program" }),
    ])
    .returning();
  const [theirs] = await db
    .insert(radarOpportunities)
    .values([eventFind(OTHER, "theirs", new Date(now.getTime() + 2 * DAY), { status: "dismissed" })])
    .returning();
  let listed = await getRecommendedUpcomingEvents(USER, now);
  check("two open future events, soonest first", listed.map((e) => e.id).join() === [soon.id, later.id].join(), listed.map((e) => e.title).join());
  check("the venue comes from the proof", listed[0]?.venue === "Durham Startup Hub");
  check("the city is the one Radar searched", listed.every((e) => e.city === "Durham, NC"));
  await db.update(userSettings).set({ careerProfile: { city: "Austin, TX" } as never }).where(eq(userSettings.userId, USER));
  check("…and stays that city after the account moves", (await getRecommendedUpcomingEvents(USER, now)).every((e) => e.city === "Durham, NC"));
  check("in person, as the search asked", listed.every((e) => e.attendanceMode === "offline"));
  check("no invented match score", listed.every((e) => e.matchScore === 0));

  console.log("\nDismiss is stored; Undo brings it back");
  check("dismiss succeeds", (await dismissRecommendedEventForUser(USER, soon.id)).ok);
  listed = await getRecommendedUpcomingEvents(USER, now);
  check("gone after a reload", !listed.some((e) => e.id === soon.id), listed.map((e) => e.title).join());
  const [row] = await db.select().from(radarOpportunities).where(eq(radarOpportunities.id, soon.id));
  check("dismissed on the Radar row too", row?.status === "dismissed", row?.status);
  check("dismissing it again is refused", !(await dismissRecommendedEventForUser(USER, soon.id)).ok);
  check("undo succeeds", (await restoreRecommendedEventForUser(USER, soon.id)).ok);
  listed = await getRecommendedUpcomingEvents(USER, now);
  check("back after Undo", listed.some((e) => e.id === soon.id));

  console.log("\nUndo touches only this account's dismissed event finds");
  check("another account's dismissed find is not restored", !(await restoreRecommendedEventForUser(USER, theirs.id)).ok);
  const [stillTheirs] = await db.select().from(radarOpportunities).where(eq(radarOpportunities.id, theirs.id));
  check("…and stays dismissed", stillTheirs?.status === "dismissed");
  check("an open find is not 'restored'", !(await restoreRecommendedEventForUser(USER, later.id)).ok);
  check("a malformed id is refused", !(await restoreRecommendedEventForUser(USER, "not-a-uuid")).ok);

  await cleanup();
  if (failures) {
    console.error(`\n${failures} event recommendation check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll event recommendation checks passed.");
});
