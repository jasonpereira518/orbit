/**
 * The reads behind chat's meeting, reminder and company panels (src/actions/chat-cards.ts):
 * only the signed-in user's rows, the "last time" line from the newest real note with a guest,
 * whether a past meeting has notes, and a company's three most recently spoken-to people.
 *
 * Runs as `demo-user` against a throwaway PGlite database, no AI key.
 * Run: npx tsx scripts/smoke-chat-cards.ts
 */
import "./smoke/_env";

// `requireUserId()` resolves to demo mode's `demo-user` with no Clerk keys in development.
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getChatCompanyCard, getChatMeetingCards, getChatReminderCards } from "../src/actions/chat-cards";
import { SentLine } from "../src/components/chat/cards/chat-card";
import { getDb } from "../src/db";
import { calendarEvents, calendarSources, contacts, interactions, reminders } from "../src/db/schema";

const USER = "demo-user";
const OTHER = "smoke-chat-cards-other";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COMPANY = "Smokecard Labs";
const ago = (ms: number) => new Date(Date.now() - ms);

async function main() {
  const db = await getDb();
  const clean = async () => {
    for (const u of [USER, OTHER]) {
      await db.delete(calendarEvents).where(eq(calendarEvents.userId, u));
      await db.delete(calendarSources).where(eq(calendarSources.userId, u));
      await db.delete(reminders).where(eq(reminders.userId, u));
      await db.delete(contacts).where(eq(contacts.userId, u));
    }
  };
  await clean();

  const person = async (userId: string, fullName: string, extra: Partial<typeof contacts.$inferInsert> = {}) =>
    (await db.insert(contacts).values({ userId, fullName, company: COMPANY, ...extra }).returning())[0];
  const [ann, bea, cal, dee, eve] = await Promise.all([
    person(USER, "Ann Ames", { closeness: 90, lastInteractionAt: ago(200 * DAY), title: "Founder" }),
    person(USER, "Bea Boone", { closeness: 10, lastInteractionAt: ago(2 * DAY) }),
    person(USER, "Cal Cole", { closeness: 95 }),
    person(USER, "Dee Dunn", { closeness: 5, lastInteractionAt: ago(30 * DAY) }),
    person(OTHER, "Eve Else", { closeness: 99, lastInteractionAt: ago(DAY) }),
  ]);

  // ---- company
  const company = await getChatCompanyCard(COMPANY);
  assert.equal(company?.total, 4, "the count is everyone of theirs, and only theirs");
  assert.deepEqual(company?.people.map((p) => p.name), ["Bea Boone", "Dee Dunn", "Ann Ames"], "the three spoken to most recently, newest first");
  assert.equal(company?.people[2].title, "Founder");
  assert.equal(company?.people[0].lastSpokeAt, bea.lastInteractionAt!.toISOString());

  // ---- meetings
  const source = async (userId: string) =>
    (await db.insert(calendarSources).values({ userId, provider: "google", connectionId: randomUUID(), calendarId: "primary" }).returning())[0].id;
  const [mine, theirs] = [await source(USER), await source(OTHER)];
  let n = 0;
  const meeting = async (userId: string, startAt: Date, who: (typeof ann)[]) =>
    (
      await db
        .insert(calendarEvents)
        .values({
          userId,
          sourceId: userId === USER ? mine : theirs,
          providerEventId: `smoke-card-${n++}`,
          title: `Meeting ${n}`,
          startAt,
          endAt: new Date(startAt.getTime() + HOUR),
          attendees: who.map((c) => ({ name: c.fullName, email: `${c.id}@x`, contactId: c.id })),
          attendeeCount: who.length,
        })
        .returning()
    )[0].id;
  const soon = await meeting(USER, new Date(Date.now() + 2 * HOUR), [ann, bea]);
  const bare = await meeting(USER, new Date(Date.now() + 3 * HOUR), [cal]);
  const past = await meeting(USER, ago(DAY), [dee]);
  const foreign = await meeting(OTHER, new Date(Date.now() + 2 * HOUR), [eve]);

  const note = (userId: string, contactId: string, at: Date, text: string, extra: Partial<typeof interactions.$inferInsert> = {}) =>
    db.insert(interactions).values({ userId, contactId, interactionDate: at, interactionType: "meeting", rawNotes: text, ...extra });
  await note(USER, ann.id, ago(40 * DAY), "Old note");
  await note(USER, bea.id, ago(5 * DAY), "Offered to\n share the scorecard");
  // None of these is something the user wrote about a conversation.
  await note(USER, bea.id, ago(HOUR), "Meeting: sync", { source: "google_calendar" });
  await note(USER, bea.id, ago(HOUR), "hey, free later?", { interactionType: "linkedin_message" });
  await note(USER, bea.id, ago(HOUR), "Moved to Acme", { interactionType: "job_change", source: "ai_derived" });
  await note(USER, cal.id, ago(HOUR), "  ");
  await note(USER, dee.id, ago(9 * DAY), "Before the meeting");

  const byId = async (ids: string[]) => new Map((await getChatMeetingCards(ids)).map((c) => [c.id, c]));
  let cards = await byId([soon, bare, past]);
  assert.deepEqual(cards.get(soon)?.lastTime, { name: "Bea Boone", text: "Offered to share the scorecard" }, "the newest real note with any guest");
  assert.equal(cards.get(bare)?.lastTime, null, "nothing written, no line");
  assert.equal(cards.get(past)?.noted, false, "a note from before the meeting is not a note about it");
  assert.equal(cards.get(past)?.lastTime, null, "a past meeting asks for notes instead");
  await note(USER, dee.id, ago(DAY), "What we said");
  cards = await byId([past]);
  assert.equal(cards.get(past)?.noted, true, "a note from that day counts");

  // ---- someone else's rows, and ids that are not ids
  assert.deepEqual(await getChatMeetingCards([foreign]), []);
  assert.deepEqual(await getChatMeetingCards(["nope", null as unknown as string]), []);
  const [theirReminder] = await db.insert(reminders).values({ userId: OTHER, title: "Theirs", contactId: eve.id }).returning();
  const [myReminder] = await db.insert(reminders).values({ userId: USER, title: "Mine", contactId: ann.id }).returning();
  assert.deepEqual((await getChatReminderCards([theirReminder.id, myReminder.id])).map((r) => r.title), ["Mine"]);
  // A guest id pointing at another account's contact names nobody, and leaks none of their notes.
  await note(OTHER, eve.id, ago(DAY), "Private to the other account");
  const crossed = await meeting(USER, new Date(Date.now() + HOUR), [eve]);
  const [leak] = await getChatMeetingCards([crossed]);
  assert.deepEqual([leak.attendees, leak.lastTime], [[], null]);

  // ---- a draft's sent line
  const line = (at: number, oneOfSeveral = false) =>
    renderToStaticMarkup(createElement(SentLine, { name: "Ben", at: new Date(at).toISOString(), oneOfSeveral }));
  assert.match(line(Date.now() - DAY), /Sent to Ben · /, "gone already");
  assert.match(line(Date.now() + DAY), /Scheduled for (?!around)/, "still waiting");
  assert.match(line(Date.now() - DAY, true), /An email from this answer went to Ben · /, "gone, or another one to them has");
  assert.match(line(Date.now() + DAY, true), /An email from this answer is scheduled for (?!around)/, "waiting, or another one is");

  await clean();
  console.log("chat-cards smoke passed");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
