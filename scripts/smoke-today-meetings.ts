/**
 * Today's meetings on the dashboard (`loadTodayMeetings`), and that they and the due rows
 * (`loadTodayDue`) never show the same thing twice or lose it between them.
 *
 * Seed, at 15:00 UTC: a call you are in, one later with a contact and a stranger, one declined,
 * an all-day event, one tomorrow, one whose link is not a web address; and four meetings Orbit
 * keeps: one later today, one that is also on the calendar, one with a date and no time. A
 * fourth is on the calendar too, but as something you declined there.
 *
 * Run: npx tsx scripts/smoke-today-meetings.ts
 */
import "./smoke/_env";

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { calendarEvents, calendarSources, contacts, reminders } from "../src/db/schema";
import { loadTodayDue } from "../src/lib/due-counts";
import { loadTodayMeetings } from "../src/lib/today-meetings";
import { checker } from "./smoke/check";

const USER = "smoke-today-meetings-user";
const t = checker();
const NOW = new Date("2026-12-22T15:00:00Z");
const at = (iso: string) => new Date(iso);

async function main() {
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(calendarSources).where(eq(calendarSources.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));

  const [nina, omar] = await db
    .insert(contacts)
    .values([
      { userId: USER, fullName: "Dr. Nina Patel", email: "nina@example.com" },
      { userId: USER, fullName: "Omar Haddad", profileImageUrl: "https://example.com/omar.jpg" },
    ])
    .returning();
  const [source] = await db
    .insert(calendarSources)
    .values({ userId: USER, provider: "google", connectionId: randomUUID(), calendarId: "primary" })
    .returning();
  const event = (key: string, title: string, start: string, over: Partial<typeof calendarEvents.$inferInsert> = {}) => ({
    userId: USER, sourceId: source.id, providerEventId: key, title, startAt: at(start), endAt: new Date(at(start).getTime() + 30 * 60_000), ...over,
  });
  const guests = [
    { email: "sam@new.example", name: "", contactId: null },
    { email: "nina@example.com", name: "", contactId: null },
  ];
  await db.insert(calendarEvents).values([
    event("standup", "Standup", "2026-12-22T14:45:00Z"),
    event("nina", "Roadmap", "2026-12-22T19:00:00Z", { attendees: guests, attendeeCount: 4, conferenceKind: "meet", conferenceUrl: "https://meet.google.com/abc" }),
    event("no", "Declined", "2026-12-22T17:00:00Z", { selfResponse: "declined" }),
    event("holiday", "Holiday", "2026-12-22T00:00:00Z", { allDay: true, endAt: at("2026-12-23T00:00:00Z") }),
    event("tomorrow", "Tomorrow", "2026-12-23T09:00:00Z"),
    event("odd", "Odd link", "2026-12-22T20:00:00Z", { conferenceUrl: "javascript:alert(1)" }),
  ]);
  const meet = (title: string, dueDate: Date, over: Partial<typeof reminders.$inferInsert> = {}) => ({ userId: USER, title, dueDate, status: "pending" as const, actionKind: "meet" as const, ...over });
  await db.insert(reminders).values([
    meet("Coffee with Omar Haddad", at("2026-12-22T21:30:00Z"), { contactId: omar.id }),
    meet("Roadmap", at("2026-12-22T19:00:00Z"), { calendarEventKey: "nina" }),
    meet("Kept anyway", at("2026-12-22T22:30:00Z"), { calendarEventKey: "no", description: "Bring the lease" }),
    meet("Meet the landlord", at("2026-12-22T12:00:00Z")),
  ]);

  const found = await loadTodayMeetings(USER, "UTC", NOW);
  t.check(
    "what is left of today, by time; nothing declined, all-day, tomorrow's or twice",
    JSON.stringify(found.map((m) => m.title)) === JSON.stringify(["Standup", "Roadmap", "Odd link", "Coffee with Omar Haddad", "Kept anyway"]),
    JSON.stringify(found.map((m) => m.title))
  );
  const [standup, roadmap, odd, coffee, anyway] = found;
  t.check("one that has started says Now", standup?.time === "Now" && roadmap?.time === "7:00 PM", `${standup?.time} / ${roadmap?.time}`);
  t.check("names the guest you know, though the calendar listed them second", roadmap?.contactId === nina.id && roadmap?.person?.first === "Nina", JSON.stringify(roadmap?.person));
  t.check("and says who else, where and how long", roadmap?.sub === "Dr. Nina Patel and 3 others, Google Meet, 30 minutes", String(roadmap?.sub));
  t.check("offers to add the one you don't", JSON.stringify(roadmap?.strangers) === JSON.stringify([{ name: "", email: "sam@new.example" }]), JSON.stringify(roadmap?.strangers));
  t.check("can be joined, recorded and prepared for", Boolean(roadmap?.join && roadmap.record?.includes("nina") && roadmap.prep?.startsWith("/chat?q=")));
  t.check("never offers a link that is not a web address", odd?.join === null, String(odd?.join));
  t.check("Orbit's own meeting keeps its reminder, to tick off", Boolean(coffee?.reminderId) && coffee?.contactId === omar.id && coffee?.record === null, JSON.stringify(coffee));

  t.check("and can be edited from its row", anyway?.reminder?.description === "Bring the lease" && anyway.reminder.actionKind === "meet" && roadmap?.reminder === null, JSON.stringify(anyway?.reminder));
  t.check("with the face you have for them", Boolean(coffee?.person?.photo), JSON.stringify(coffee?.person));

  // The two reads split Orbit's meetings between them: each is on exactly one side.
  const due = await loadTodayDue(USER, "UTC", NOW);
  t.check(
    "the due rows hold only the one with no time of day",
    JSON.stringify(due.items.map((i) => i.title)) === JSON.stringify(["Meet the landlord"]) && due.total === 1,
    JSON.stringify(due.items.map((i) => i.title))
  );

  const evening = await loadTodayMeetings(USER, "America/Los_Angeles", at("2026-12-23T02:00:00Z"));
  t.check("the day is the viewer's: tomorrow's 9:00 UTC is still tomorrow in Los Angeles", evening.length === 0, JSON.stringify(evening.map((m) => m.title)));

  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(calendarSources).where(eq(calendarSources.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  t.done("today-meetings smoke tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
