/**
 * The two edits that used to exist only in chat, now on the page:
 *
 * - `saveMeetingDetails`: the meeting page renames a meeting and fixes its guest list
 *   (`MeetingDetailsEditor`). Its input is now validated, and it touches only your own meeting.
 * - `setSpokeTo`: the event roster marks a linked person as someone you talked to, or not
 *   (`AttendeeRoster`). Only your own event's rows move.
 *
 * Runs the real server actions as demo mode's `demo-user`, like smoke-outreach-guards.
 *
 * Run: npx tsx scripts/smoke-meeting-attendee-edits.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { eventAttendees, events, meetingSessions } from "../src/db/schema";
import { ensureUserSettings } from "../src/lib/user-settings";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { saveMeetingDetails } from "../src/actions/meetings";
import { setSpokeTo } from "../src/actions/events";

const USER = "demo-user";
const OTHER = "smoke-meeting-edits-other";
const TAG = "smoke-meeting-attendee-edits";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** `revalidatePath` throws outside a request, after the action's writes have landed. */
async function outsideRequest<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof Error && err.message.includes("static generation store")) return undefined;
    throw err;
  }
}

async function cleanup() {
  const db = await getDb();
  await db.delete(meetingSessions).where(inArray(meetingSessions.title, [`${TAG} mine`, `${TAG} theirs`, "Weekly 1:1 with Sam"]));
  await db.delete(events).where(inArray(events.title, [`${TAG} mine`, `${TAG} theirs`]));
}

run(async () => {
  await cleanup();
  await ensureUserSettings(USER);
  const db = await getDb();

  console.log("Meeting title and guests from the page");
  const [mine] = await db
    .insert(meetingSessions)
    .values({ userId: USER, title: `${TAG} mine`, status: "analyzed", attendees: [{ name: "Sam Lee", email: "sam@example.com" }] })
    .returning();
  const [theirs] = await db
    .insert(meetingSessions)
    .values({ userId: OTHER, title: `${TAG} theirs`, status: "analyzed" })
    .returning();

  const saved = await saveMeetingDetails(mine.id, {
    title: "Weekly 1:1 with Sam",
    attendees: [{ name: "Sam Lee", email: "sam@example.com" }, { name: "Priya Shah" }],
  });
  check("a rename and a new guest save", saved.ok, JSON.stringify(saved));
  const [after] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, mine.id));
  check("the title is stored", after?.title === "Weekly 1:1 with Sam", after?.title ?? "");
  check("the guest list is stored, keeping an existing email", after?.attendees.length === 2 && after.attendees[0]?.email === "sam@example.com", JSON.stringify(after?.attendees));

  const removed = await saveMeetingDetails(mine.id, { attendees: [{ name: "Priya Shah" }] });
  const [afterRemove] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, mine.id));
  check("removing a guest leaves the title alone", removed.ok && afterRemove?.title === "Weekly 1:1 with Sam" && afterRemove.attendees.length === 1);

  // `meetingDetailsSchema` refuses only what is far past the limits; `updateMeetingDetails`
  // trims a title to 200 characters and drops blank guests.
  const absurd = await saveMeetingDetails(mine.id, { title: "x".repeat(2_001) });
  check("a title far past the limit is refused before any write", !absurd.ok && absurd.error === INVALID_INPUT_MESSAGE, JSON.stringify(absurd));
  const stray = await saveMeetingDetails(mine.id, { title: "Weekly 1:1 with Sam", extra: true } as never);
  check("an unknown field is refused", !stray.ok && stray.error === INVALID_INPUT_MESSAGE, JSON.stringify(stray));
  await saveMeetingDetails(mine.id, { title: "y".repeat(201), attendees: [{ name: "Priya Shah" }, { name: "  " }] });
  const [trimmed] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, mine.id));
  check("a long title is cut to 200 characters", trimmed?.title?.length === 200, String(trimmed?.title?.length));
  check("a blank guest is dropped", trimmed?.attendees.length === 1 && trimmed.attendees[0].name === "Priya Shah", JSON.stringify(trimmed?.attendees));
  await saveMeetingDetails(mine.id, { title: "Weekly 1:1 with Sam" });
  const notAnId = await saveMeetingDetails("not-a-uuid", { title: "Nope" });
  check("a malformed id changes nothing", !notAnId.ok);
  const other = await saveMeetingDetails(theirs.id, { title: "Hijacked" });
  const [theirsAfter] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, theirs.id));
  check("another account's meeting is not found", !other.ok && theirsAfter?.title === `${TAG} theirs`, JSON.stringify(other));

  console.log("\nTalked to, from the event roster");
  const [event] = await db.insert(events).values({ userId: USER, title: `${TAG} mine` }).returning();
  const [theirEvent] = await db.insert(events).values({ userId: OTHER, title: `${TAG} theirs` }).returning();
  const [ada] = await db
    .insert(eventAttendees)
    .values({ eventId: event.id, userId: USER, fullName: "Ada Guest", identityKey: `${TAG}:ada`, spokeTo: 0 } as typeof eventAttendees.$inferInsert)
    .returning();
  const [notMine] = await db
    .insert(eventAttendees)
    .values({ eventId: theirEvent.id, userId: OTHER, fullName: "Not Mine", identityKey: `${TAG}:theirs`, spokeTo: 0 } as typeof eventAttendees.$inferInsert)
    .returning();

  await outsideRequest(setSpokeTo(event.id, [ada.id], true));
  let [row] = await db.select().from(eventAttendees).where(eq(eventAttendees.id, ada.id));
  check("marking someone as talked to sticks", row?.spokeTo === 1, String(row?.spokeTo));
  await outsideRequest(setSpokeTo(event.id, [ada.id], false));
  [row] = await db.select().from(eventAttendees).where(eq(eventAttendees.id, ada.id));
  check("…and so does taking it back", row?.spokeTo === 0, String(row?.spokeTo));
  await outsideRequest(setSpokeTo(theirEvent.id, [notMine.id], true));
  const [stillTheirs] = await db.select().from(eventAttendees).where(eq(eventAttendees.id, notMine.id));
  check("another account's attendee does not move", stillTheirs?.spokeTo === 0, String(stillTheirs?.spokeTo));

  await cleanup();
  await db.delete(events).where(eq(events.userId, OTHER));
  if (failures) {
    console.error(`\n${failures} meeting/attendee edit check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll meeting and attendee edit checks passed.");
});
