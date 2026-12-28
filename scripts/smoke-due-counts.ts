/**
 * One definition of "due": the dashboard's Due reminders tile, the Reminders rail's Today, the
 * bell and the Cosmo chip all read `getDueCounts` (src/lib/due-counts.ts), so the numbers agree.
 *
 * Seed: 3 reminders due today, 1 due later today, 2 overdue, 2 upcoming, 1 undated, 2 met
 * contacts with a due follow-up; plus three that must NOT be counted as due reminders: a
 * generated reminder about an unmet contact (not alertable), a generated reminder paired with a
 * due follow-up, and the "Follow up with" twin of the other due follow-up.
 * Due reminders = 6 (today + later today + overdue), follow-ups = 2, total = 8. Each count equals
 * the list it opens: the rail's Today is the Today view's total, and the bell's "Due now" rows
 * are the breakdown's total.
 *
 * Then importance (what Cosmo speaks of): the six due reminders were written by the person, so
 * all six are important; the follow-ups are outer circle, so they are not. Made by Orbit instead,
 * the same normal reminders are not important and the Cosmo chip stays quiet. Marking one
 * critical, one high and Ada inner-circle makes three important, and `loadTopDue` names exactly
 * those, critical first, never the unmet contact or the paired reminder.
 *
 * Run: npx tsx scripts/smoke-due-counts.ts
 */
import "./smoke/_env";

import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, interactions, reminders } from "../src/db/schema";
import { getDueCounts, loadTodayDue, loadTopDue } from "../src/lib/due-counts";
import { getDashboardData } from "../src/lib/reminders";
import { listContactsPage } from "../src/lib/contacts-page-query";
import { desktopNotificationItems, loadNotificationPanel } from "../src/lib/notification-panel";
import { queryReminderRailCounts, queryRemindersPage } from "../src/lib/reminders-page-query";
import { allNudges, nudgeInput } from "../src/lib/cosmo/nudge";
import { checker } from "./smoke/check";

const USER = "smoke-due-counts-user";
const TZ = "UTC";
const t = checker();

async function main() {
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));

  // Noon UTC of the real UTC day, so the seed rows sit on fixed sides of "now" (10:30 before it,
  // 23:30 after it) whatever the wall clock says. Every read below is handed this same `now`.
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 5, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  const at = (offsetDays: number) => {
    const d = new Date(now.getTime() + offsetDays * day);
    d.setUTCHours(10, 30, 0, 0);
    return d;
  };
  const rows: { title: string; dueDate: Date | null }[] = [
    ...[1, 2, 3].map((n) => ({ title: `today ${n}`, dueDate: at(0) })),
    ...[1, 2].map((n) => ({ title: `overdue ${n}`, dueDate: at(-n - 1) })),
    ...[1, 2].map((n) => ({ title: `upcoming ${n}`, dueDate: at(n + 1) })),
    { title: "undated", dueDate: null },
  ];
  await db.insert(reminders).values(rows.map((r) => ({ userId: USER, ...r, status: "pending" as const })));

  const laterToday = new Date(now);
  laterToday.setUTCHours(23, 30, 0, 0);
  await db.insert(reminders).values({ userId: USER, title: "later today", dueDate: laterToday, status: "pending" });

  const people: { id: string; name: string; due: Date }[] = [];
  for (const name of ["Ada Due", "Grace Due"]) {
    const [c] = await db
      .insert(contacts)
      .values({ userId: USER, fullName: name, nextFollowUpAt: dayStart })
      .returning();
    people.push({ id: c.id, name, due: c.nextFollowUpAt! });
    // Met people may alert (met-contact.ts).
    await db.insert(interactions).values({
      userId: USER,
      contactId: c.id,
      interactionType: "meeting",
      interactionDate: new Date(now.getTime() - 30 * day),
    });
  }

  const [unmet] = await db.insert(contacts).values({ userId: USER, fullName: "Never Met" }).returning();
  // A follow-up clock on someone never met: no surface counts it as due, the Contacts filter included.
  await db.insert(contacts).values({ userId: USER, fullName: "Unmet Due", nextFollowUpAt: dayStart });
  await db.insert(reminders).values([
    // Generated about someone never met: may not alert, so not due work.
    { userId: USER, title: "Send Never the write-up", dueDate: at(0), status: "pending", contactId: unmet.id, createdBy: "system", reminderType: "generated" },
    // Generated beside a due follow-up: the follow-up row already shows it.
    { userId: USER, title: "Send Ada the write-up", dueDate: at(0), status: "pending", contactId: people[0].id, createdBy: "system", reminderType: "generated" },
    // The day preset's twin of the clock: same instant, the scheduler's wording.
    { userId: USER, title: `Follow up with ${people[1].name}`, dueDate: people[1].due, status: "pending", contactId: people[1].id, createdBy: "system" },
  ]);

  const due = await getDueCounts(USER, TZ, now);
  t.check("getDueCounts: 6 reminders, 2 follow-ups, 8 total", due.reminders === 6 && due.followUps === 2 && due.total === 8, JSON.stringify(due));
  t.check("the six reminders the person wrote are important; outer-circle follow-ups are not", due.important === 6, String(due.important));

  // The same twin, booked by the person: the reminder is folded into the follow-up, so its
  // importance has to travel with it.
  const setTwin = (set: Partial<typeof reminders.$inferInsert>) =>
    db.update(reminders).set(set).where(and(eq(reminders.userId, USER), eq(reminders.title, `Follow up with ${people[1].name}`)));
  const graceWhy = async () => (await loadTopDue(USER, TZ, now, 20)).items.find((i) => i.kind === "follow_up" && i.id === people[1].id)?.why;
  await setTwin({ createdBy: "user" });
  t.check("a follow-up you booked yourself is important, however distant the person", (await getDueCounts(USER, TZ, now)).important === 7);
  t.check("and it is named as your reminder, not as a close contact", (await graceWhy()) === "your reminder", String(await graceWhy()));
  await db.update(contacts).set({ priorityLevel: 2 }).where(eq(contacts.id, people[1].id));
  t.check("someone close anyway is still named a close contact", (await graceWhy()) === "close contact", String(await graceWhy()));
  await db.update(contacts).set({ priorityLevel: 0 }).where(eq(contacts.id, people[1].id));
  await setTwin({ dueDate: at(5) });
  t.check("your reminder for another day does not lift today's follow-up", (await getDueCounts(USER, TZ, now)).important === 6);
  await setTwin({ dueDate: people[1].due, priority: "low" });
  t.check("nor does one marked low", (await getDueCounts(USER, TZ, now)).important === 6);
  await setTwin({ createdBy: "system", priority: "normal" });

  const dash = await getDashboardData(USER, { tz: TZ, now });
  t.check("dashboard Due reminders = 6", dash.stats.dueReminders === 6, String(dash.stats.dueReminders));
  t.check("dashboard Due follow-ups = 2", dash.stats.dueFollowUps === 2, String(dash.stats.dueFollowUps));

  // The tile links to /contacts?followUp=due, so that list must be the same people.
  const dueList = await listContactsPage(USER, { followUp: "due" });
  t.check("Contacts \"due follow-ups\" filter = the Due follow-ups count", dueList.total === due.followUps, `${dueList.total} vs ${due.followUps}`);

  const rail = await queryReminderRailCounts(db, USER, { tz: TZ, inboxId: null, now });
  const todayList = await queryRemindersPage(db, USER, { view: "today", listId: null, tz: TZ, limit: 200 }, { inboxId: null, now });
  t.check("Reminders rail Today = the Today view's total", rail.counts.today === todayList.total, `${rail.counts.today} vs ${todayList.total}`);

  const panel = await loadNotificationPanel(USER, now, { withAlerts: false, tz: TZ });
  t.check("bell breakdown = 6 reminders + 2 follow-ups", panel.dueBreakdown.reminders === 6 && panel.dueBreakdown.followUps === 2, JSON.stringify(panel.dueBreakdown));
  t.check("bell dueCount = 8", panel.dueCount === 8, String(panel.dueCount));
  const dueRows = panel.items.filter((i) => i.urgency === "due").length;
  t.check('the bell\'s "Due now" rows = the breakdown total', dueRows === panel.dueBreakdown.reminders + panel.dueBreakdown.followUps, `${dueRows} rows`);

  // A reminder due at 23:30 counts as due today in the bell, but must not raise an OS notification
  // at noon (and spend its id); one due at 10:30 may.
  const desktop = desktopNotificationItems(panel.items, now, new Set(), 50);
  t.check("a reminder due later today is not in the desktop list", !desktop.some((i) => i.title === "later today"), JSON.stringify(desktop.map((i) => i.title)));
  t.check("a reminder already past its time is", desktop.some((i) => i.title === "today 1"));
  t.check("the later reminder still counts in the bell", panel.items.some((i) => i.title === "later today" && i.urgency === "due"));

  const own = allNudges(nudgeInput({ nextMeeting: null, unloggedMeeting: null, radarNew: 0, panel }), now.getTime()).find((n) => n.kind === "due");
  t.check('their own reminders: chip says "6 important"', own?.chip === "6 important", own?.chip ?? "none");

  // The same reminders, made by Orbit rather than typed: normal priority is backlog, not news.
  await db.execute(sql`update reminders set created_by = 'system' where user_id = ${USER} and contact_id is null`);
  const made = await loadNotificationPanel(USER, now, { withAlerts: false, tz: TZ });
  t.check("made by Orbit: still 8 due, none important", made.dueCount === 8 && made.importantDueCount === 0, `${made.dueCount} / ${made.importantDueCount}`);
  const quiet = allNudges(nudgeInput({ nextMeeting: null, unloggedMeeting: null, radarNew: 0, panel: made }), now.getTime()).find((n) => n.kind === "due");
  t.check("8 small things due: Cosmo's chip says nothing", quiet === undefined, quiet?.chip ?? "none");

  // Set from the browser extension: the person chose it, exactly as if they had typed it here.
  await db.execute(sql`update reminders set created_by = 'extension' where user_id = ${USER} and contact_id is null`);
  const fromExtension = await loadTopDue(USER, TZ, now);
  t.check("set in the extension: important like their own", fromExtension.important === 6, String(fromExtension.important));
  t.check("and Cosmo calls it theirs", fromExtension.items.some((i) => i.kind === "reminder" && i.why === "your reminder"), JSON.stringify(fromExtension.items.map((i) => i.why)));
  await db.execute(sql`update reminders set created_by = 'system' where user_id = ${USER} and contact_id is null`);

  await db.update(reminders).set({ priority: "critical" }).where(and(eq(reminders.userId, USER), eq(reminders.title, "overdue 1")));
  await db.update(reminders).set({ priority: "high" }).where(and(eq(reminders.userId, USER), eq(reminders.title, "today 1")));
  // Priority on the generated twin must not leak in: the follow-up row already stands for it.
  await db.update(reminders).set({ priority: "critical" }).where(and(eq(reminders.userId, USER), eq(reminders.title, "Send Ada the write-up")));
  await db.update(reminders).set({ priority: "critical" }).where(and(eq(reminders.userId, USER), eq(reminders.title, "Send Never the write-up")));
  await db.execute(sql`update contacts set closeness_breakdown = '{"tier":"inner"}'::jsonb where id = ${people[0].id}`);

  const ranked = await getDueCounts(USER, TZ, now);
  t.check("important = critical + high + inner circle = 3; total unchanged", ranked.important === 3 && ranked.total === 8, JSON.stringify(ranked));
  const top = await loadTopDue(USER, TZ, now);
  const labels = top.items.map((i) => i.label);
  t.check(
    "top due: critical first, then the tier-1 items oldest first",
    JSON.stringify(labels) === JSON.stringify(["overdue 1", "Follow up with Ada Due", "today 1"]),
    JSON.stringify(labels)
  );
  t.check("never the unmet contact's or the paired reminder", !labels.some((l) => l.includes("write-up")));
  t.check("loadTopDue carries the same counts", top.important === 3 && top.total === 8, JSON.stringify(top));
  t.check("capped at the limit", (await loadTopDue(USER, TZ, now, 2)).items.length === 2);

  // The dashboard's Today list: the same items in the same order as Cosmo's, one row per person,
  // with the counts every other surface shows read in the same statement.
  const day1 = await loadTodayDue(USER, TZ, now);
  const titles = day1.items.map((i) => i.title);
  t.check("Today opens with what Cosmo names, in that order", JSON.stringify(titles.slice(0, 3)) === JSON.stringify(labels), JSON.stringify(titles));
  t.check(
    "Today's counts are getDueCounts'",
    day1.reminders === ranked.reminders && day1.followUps === ranked.followUps && day1.important === ranked.important,
    JSON.stringify({ ...day1, items: day1.items.length })
  );
  t.check("behind the three important things: one person, two tasks about nobody", day1.people === 1 && day1.tasks === 2, `${day1.people} / ${day1.tasks}`);
  t.check("everything due is counted, loaded or not", day1.total === 8 && day1.items.length <= 8, `${day1.total} / ${day1.items.length}`);
  t.check("nothing upcoming or undated is on it", !titles.some((x) => x.startsWith("upcoming") || x === "undated"), JSON.stringify(titles));
  t.check("with things due, nothing is looked up for later", day1.next === null, JSON.stringify(day1.next));
  const clear = await loadTodayDue(USER, TZ, new Date(now.getTime() - 5 * day));
  t.check("on a clear day the list is empty and says what comes next", clear.items.length === 0 && clear.total === 0 && clear.next?.title === "overdue 2", JSON.stringify(clear));

  // Ada also has a reminder the person wrote: hers must fold into one row, the more important one.
  await db.insert(reminders).values({ userId: USER, title: "Send Ada the photos", dueDate: at(-3), status: "pending", priority: "critical", contactId: people[0].id, actionKind: "email" });
  // A meeting Orbit keeps for later today is due today in every count, but is on Today as a meeting.
  const soon = new Date(now.getTime() + 3 * 3_600_000 + 30 * 60_000);
  await db.insert(reminders).values({ userId: USER, title: "Coffee with Grace", dueDate: soon, status: "pending", contactId: people[1].id, actionKind: "meet" });
  const day2 = await loadTodayDue(USER, TZ, now);
  const ada = day2.items.filter((i) => i.contactId === people[0].id);
  t.check("a person with two due things has one row, the more important one", ada.length === 1 && ada[0]?.title === "Send Ada the photos", JSON.stringify(ada.map((a) => a.title)));
  t.check("the row carries what its button needs", ada[0]?.kind === "reminder" && ada[0]?.actionKind === "email", JSON.stringify(ada[0]));
  t.check("a meeting still to come is not in the due rows", !day2.items.some((i) => i.title === "Coffee with Grace"), JSON.stringify(day2.items.map((i) => i.title)));
  t.check("nor in what is left over, nor a person waiting to hear from you", day2.total === 9 && day2.people === 1, `${day2.total} / ${day2.people}`);
  const counts2 = await getDueCounts(USER, TZ, now);
  t.check("while the tile still counts it, as the bell does", day2.reminders === counts2.reminders && day2.reminders === 8, `${day2.reminders} vs ${counts2.reminders}`);
  await db.delete(reminders).where(and(eq(reminders.userId, USER), inArray(reminders.title, ["Send Ada the photos", "Coffee with Grace"])));

  // Due the same day and as important as each other: the reminder's own words say more than
  // "Follow up with Ada", whichever of the two was saved a moment earlier.
  const adaShows = async (title: string) => (await loadTodayDue(USER, TZ, now)).items.find((i) => i.contactId === people[0].id)?.title === title;
  const [adaBefore] = await db.select({ at: contacts.nextFollowUpAt }).from(contacts).where(eq(contacts.id, people[0].id));
  for (const minutes of [-1, 1]) {
    await db.insert(reminders).values({ userId: USER, title: "Send Ada the notes", dueDate: new Date(adaBefore.at!.getTime() + minutes * 60_000), status: "pending", priority: "high", contactId: people[0].id });
    t.check(`a reminder is shown before a bare follow-up due the same day (${minutes > 0 ? "later" : "earlier"} by a minute)`, await adaShows("Send Ada the notes"));
    await db.delete(reminders).where(and(eq(reminders.userId, USER), eq(reminders.title, "Send Ada the notes")));
  }

  const dash2 = await getDashboardData(USER, { tz: TZ, now });
  t.check("the dashboard hands over that same list", JSON.stringify(dash2.today.items.map((i) => i.id)) === JSON.stringify(day1.items.map((i) => i.id)) && dash2.today.day === now.toISOString().slice(0, 10), JSON.stringify(dash2.today.items.map((i) => i.title)));
  await db.update(contacts).set({ lastInteractionAt: at(-30) }).where(eq(contacts.id, people[0].id));
  const touched = (await getDashboardData(USER, { tz: TZ, now })).contactById.get(people[0].id);
  t.check("someone updated recently keeps their last touch", touched?.lastInteractionAt?.getTime() === at(-30).getTime(), JSON.stringify(touched));
  t.check("and can name everyone on it", dash2.today.items.every((i) => !i.contactId || dash2.contactById.has(i.contactId)));

  const loud = await loadNotificationPanel(USER, now, { withAlerts: false, tz: TZ });
  const chip = allNudges(nudgeInput({ nextMeeting: null, unloggedMeeting: null, radarNew: 0, panel: loud }), now.getTime()).find((n) => n.kind === "due");
  t.check('chip says "3 important"; the bell still counts 8', chip?.chip === "3 important" && loud.dueCount === 8, `${chip?.chip ?? "none"} / ${loud.dueCount}`);

  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  t.done("due-counts smoke tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
