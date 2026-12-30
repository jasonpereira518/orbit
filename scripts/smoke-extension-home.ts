/**
 * The panel's Home (what's due, who you touched lately), its search, and Done with Undo.
 *
 * Home's "due" must be the reminders page's Today view exactly (the same reminders, in the
 * same order) or the panel and /reminders disagree about what the user owes. Done is the
 * app's own `completeReminder`, so it ends the matching follow-up too; Undo is a snapshot that
 * comes back from the browser, so what it may say and whose rows it may touch are pinned here.
 *
 * Runs against a throwaway PGlite database. Run: npx tsx scripts/smoke-extension-home.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { eq, inArray } from "drizzle-orm";
import { GET as HOME } from "../src/app/api/extension/home/route";
import { POST as REMINDERS } from "../src/app/api/extension/reminders/route";
import { getDb } from "../src/db";
import { appSurfaceFlags, contacts, linkedinAvatars, productEvents, reminders, userSettings } from "../src/db/schema";
import type {
  ExtensionResponse,
  HomeResponse,
  ReminderActionResponse,
  ReminderCompletion,
} from "../src/lib/extension/contract";
import { loadHome } from "../src/lib/extension/home";
import { keywordSearch } from "../src/lib/extension/search";
import { queryRemindersPage } from "../src/lib/reminders-page-query";
import { invalidateHiddenSurfaceKeys, setSurfaceTiers } from "../src/lib/surface-visibility";
import { checker } from "./smoke/check";

const USER = "smoke-ext-home-user";
const OTHER = "smoke-ext-home-other";
const ADMIN = "smoke-ext-home-admin";
const SECRET = "smoke-extension-dev-secret";
const SLUG = "smoke-ext-home-cleo";
const DAY = 86_400_000;

const { check, done } = checker();
const env = process.env as Record<string, string | undefined>;

async function cleanup() {
  const db = await getDb();
  await db.delete(reminders).where(inArray(reminders.userId, [USER, OTHER]));
  await db.delete(contacts).where(inArray(contacts.userId, [USER, OTHER]));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
  await db.delete(productEvents).where(eq(productEvents.userId, USER));
  await db.delete(linkedinAvatars).where(eq(linkedinAvatars.slug, SLUG));
  await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.hiddenBy, ADMIN));
  invalidateHiddenSurfaceKeys();
}

/** The routes' local-dev sign-in: NODE_ENV=development, a shared secret and a user id. */
async function call<T>(handler: (req: Request) => Promise<Response>, path: string, body?: unknown) {
  const res = await handler(
    new Request(`https://orbit.test/api/extension${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-orbit-dev-secret": SECRET },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
  return { status: res.status, body: (await res.json()) as ExtensionResponse<T> };
}

async function home(tz: string): Promise<HomeResponse> {
  const { body } = await call<HomeResponse>(HOME, `/home?tz=${encodeURIComponent(tz)}`);
  if (!body.ok) throw new Error(`home: ${body.error.code}`);
  return body.data;
}

const remind = (body: unknown) => call<ReminderActionResponse>(REMINDERS, "/reminders", body);

async function remindOk(body: unknown): Promise<ReminderActionResponse> {
  const res = await remind(body);
  if (!res.body.ok) throw new Error(`reminders: ${res.body.error.code} ${res.body.error.message}`);
  return res.body.data;
}

run(async () => {
  await cleanup();
  const db = await getDb();
  await db.insert(userSettings).values([USER, OTHER].map((userId) => ({ userId, onboardingCompletedAt: new Date() })));

  const past = (days: number) => new Date(Date.now() - days * DAY);
  const person = async (values: Partial<typeof contacts.$inferInsert> & { fullName: string }) =>
    (await db.insert(contacts).values({ userId: USER, ...values }).returning())[0];
  const remindersFor = (rows: Array<Partial<typeof reminders.$inferInsert> & { title: string }>) =>
    db.insert(reminders).values(rows.map((row) => ({ userId: USER, ...row }))).returning();
  const contactRow = async (id: string) => (await db.query.contacts.findFirst({ where: eq(contacts.id, id) }))!;
  const clock = async (contact: { id: string }) => (await contactRow(contact.id)).nextFollowUpAt;
  const statusOf = async (id: string) => (await db.query.reminders.findFirst({ where: eq(reminders.id, id) }))!.status;

  const amara = await person({
    fullName: "Amara Osei",
    company: "Stripe",
    profileImageUrl: "https://media.example.com/amara.jpg",
    updatedAt: past(1),
  });
  const ben = await person({
    fullName: "Ben Tate",
    company: "Acme",
    // 120 KB of base64 is exactly what must never cross the wire.
    profileImageUrl: "data:image/png;base64,AAAA",
    updatedAt: new Date(),
  });
  // No photo of her own: hers is the one Orbit shares between accounts.
  await db.insert(linkedinAvatars).values({ slug: SLUG, imageUrl: "https://media.example.com/cleo.jpg", source: "extension" });
  const cleo = await person({ fullName: "Cleo Marsh", linkedinUrl: `https://www.linkedin.com/in/${SLUG}`, updatedAt: past(2) });
  const dana = await person({ userId: OTHER, fullName: "Dana Stranger", company: "Stripe" });

  // 11 overdue (so the cap of 10 bites), one due today, one in the future, one done.
  await remindersFor([
    ...Array.from({ length: 11 }, (_, i) => ({
      title: `Overdue ${i + 1}`,
      dueDate: past(20 - i),
      contactId: [amara.id, cleo.id][i],
    })),
    { title: "Due today", dueDate: new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) },
    { title: "Next week", dueDate: past(-5) },
    { title: "Already done", dueDate: past(3), status: "done" },
  ]);
  const [theirs] = await remindersFor([{ userId: OTHER, title: "Someone else's", dueDate: past(2) }]);

  // Straight to the loader, and before the sign-in below: that makes every account a demo
  // account, which no plan rule applies to.
  console.log("\na plan without Reminders");
  await setSurfaceTiers(ADMIN, "page.reminders", ["max", "lifetime"]);
  const locked = await loadHome(USER, "UTC");
  check(
    "with Reminders locked to a paid plan, due is null and recent people still load",
    locked.dueReminders === null && locked.recentContacts.length > 0
  );
  check("…and the total gives nothing away", locked.dueReminderTotal === 0, String(locked.dueReminderTotal));
  await db.update(userSettings).set({ compedPlan: "max" }).where(eq(userSettings.userId, USER));
  check("a plan that has Reminders gets the list", (await loadHome(USER, "UTC")).dueReminderTotal === 12);

  env.NODE_ENV = "development";
  env.ORBIT_DEMO_DATA = "off";
  env.EXTENSION_DEV_SECRET = SECRET;
  env.EXTENSION_DEV_USER_ID = USER;

  console.log("\ndue");
  const start = await home("UTC");
  const due = start.dueReminders ?? [];
  const titles = due.map((r) => r.title);
  check("the list is capped at 10", due.length === 10, String(due.length));
  check("…but the total is exact: 11 overdue + 1 today", start.dueReminderTotal === 12, String(start.dueReminderTotal));
  check("today's comes first, however many are overdue", titles[0] === "Due today", titles[0]);
  check("…and isn't called overdue, while the rest are", due.every((r, i) => r.overdue === i > 0));
  const amaras = due.find((r) => r.title === "Overdue 1");
  const cleos = due.find((r) => r.title === "Overdue 2");
  check(
    "a reminder carries its contact, with their photo",
    amaras?.contact?.fullName === "Amara Osei" && amaras.contact.photoUrl === "https://media.example.com/amara.jpg",
    JSON.stringify(amaras?.contact)
  );
  check(
    "…the shared photo when that is the one Orbit shows",
    cleos?.contact?.photoUrl === "https://media.example.com/cleo.jpg",
    JSON.stringify(cleos?.contact)
  );
  check("a reminder without one says so", due.every((r) => (r.contact === null) === (r !== amaras && r !== cleos)));
  check("future reminders are not due", !titles.includes("Next week"));
  check("done reminders are not due", !titles.includes("Already done"));
  check("another user's reminders never appear", !titles.includes("Someone else's"));

  // What a simpler order gets wrong: three sharing one instant, which only the id settles, and
  // one two hours after them that New York reads as the evening before.
  const longAgo = past(30).toISOString().slice(0, 10);
  await remindersFor([
    ...["One", "Two", "Three"].map((n) => ({ title: `Same instant ${n}`, dueDate: new Date(`${longAgo}T00:00:00Z`) })),
    { title: "The evening before", dueDate: new Date(`${longAgo}T02:00:00Z`) },
  ]);
  for (const tz of ["UTC", "America/New_York"]) {
    const panel = await home(tz);
    const page = await queryRemindersPage(db, USER, { view: "today", listId: null, tz }, { inboxId: null });
    check(
      `the first ten are the reminders page's first ten, in its order (${tz})`,
      panel.dueReminders?.map((r) => r.id).join() === page.items.slice(0, 10).map((r) => r.id).join(),
      `${panel.dueReminders?.map((r) => r.title)} | ${page.items.slice(0, 10).map((r) => r.title)}`
    );
    check("…out of the same total", panel.dueReminderTotal === page.total, `${panel.dueReminderTotal} vs ${page.total}`);
  }

  console.log("\nrecent people");
  const recent = start.recentContacts;
  check(
    "most recently touched first, and only this user's",
    recent.map((c) => c.id).join() === [ben.id, amara.id, cleo.id].join(),
    JSON.stringify(recent.map((c) => c.fullName))
  );
  check("an inline data: photo never crosses the wire", recent[0]?.photoUrl === null);
  check("an https photo does", recent[1]?.photoUrl === "https://media.example.com/amara.jpg");
  check("so does the shared one", recent[2]?.photoUrl === "https://media.example.com/cleo.jpg", String(recent[2]?.photoUrl));

  console.log("\nsearch");
  const found = await keywordSearch(USER, "stripe");
  check("keyword finds by company, and never crosses accounts", found.length === 1 && found[0].id === amara.id, JSON.stringify(found));

  console.log("\nthe viewer's day");
  await db.delete(reminders).where(eq(reminders.userId, USER));
  // 25 hours apart, so "today" is never the same day in both.
  const ahead = (await home("Pacific/Kiritimati")).today;
  await remindersFor([{ title: "Due their today", dueDate: new Date(`${ahead}T00:00:00Z`) }]);
  const there = await home("Pacific/Kiritimati");
  check(
    "a date-only reminder for today is due today, not overdue",
    there.dueReminders?.length === 1 && there.dueReminders[0].overdue === false,
    JSON.stringify(there.dueReminders)
  );
  check("…and not due yet where that day hasn't come", (await home("Pacific/Pago_Pago")).dueReminderTotal === 0);
  const utc = await home("UTC");
  const hostile = await home("UTC'; DROP TABLE reminders; --");
  check("a nonsense timezone falls back to UTC instead of reaching SQL", hostile.today === utc.today);

  console.log("\ndone and undo");
  const followUpDue = past(21);
  const before = followUpDue.getTime();
  await db.update(contacts).set({ nextFollowUpAt: followUpDue, followUpStatus: "pending" }).where(eq(contacts.id, amara.id));
  const [followUp, deck] = await remindersFor([
    { title: "Follow up with Amara", dueDate: followUpDue, contactId: amara.id },
    { title: "Send the deck", dueDate: past(4), contactId: amara.id },
  ]);

  const { completion } = await remindOk({ action: "complete", reminderId: followUp.id });
  if (!completion) throw new Error("completing a pending reminder must return its undo");
  check("done marks the reminder done", (await statusOf(followUp.id)) === "done");
  check("done clears the matching follow-up date", (await clock(amara)) === null);
  check("the person's other reminder stays open", (await statusOf(deck.id)) === "pending");

  const second = await remindOk({ action: "complete", reminderId: followUp.id });
  check("completing one that is already done offers no undo", second.completion === null);

  const undo = (snapshot: ReminderCompletion) => remindOk({ action: "reopen", completion: snapshot });
  const reopenAgain = () => undo(completion);
  const { restored } = await undo(completion);
  check("undo brings back the reminder and the date", restored && (await clock(amara))?.getTime() === before);
  check("…pending again", (await statusOf(followUp.id)) === "pending");
  check("undo after it was changed elsewhere says so", (await reopenAgain()).restored === false);

  console.log("\nsomeone else's");
  const refused = await remind({ action: "complete", reminderId: theirs.id });
  const code = refused.body.ok ? null : refused.body.error.code;
  check("someone else's reminder is not_found", code === "not_found");
  check(
    "…in the words a missing one gets, and it stays open",
    !refused.body.ok && refused.body.error.message === "Reminder not found." && (await statusOf(theirs.id)) === "pending"
  );
  await db.update(reminders).set({ status: "done" }).where(eq(reminders.id, theirs.id));
  const aimed = await undo({ ...completion, reminderId: theirs.id });
  check("an undo can't reopen it either", aimed.restored === false && (await statusOf(theirs.id)) === "done");

  const danaBefore = JSON.stringify(await contactRow(dana.id));
  await remindOk({ action: "complete", reminderId: followUp.id });
  await undo({ ...completion, clearedFollowUp: { ...completion.clearedFollowUp!, contactId: dana.id } });
  check("an undo naming their contact changes nothing of theirs", JSON.stringify(await contactRow(dana.id)) === danaBefore);

  console.log("\nwhat an undo may say");
  await remindOk({ action: "complete", reminderId: followUp.id });
  const cleared = completion.clearedFollowUp!;
  const refusals: Array<[string, unknown]> = [
    ["a made-up status in an undo is refused", { ...completion, previousStatus: "archived" }],
    ["so is reopening it as done", { ...completion, previousStatus: "done" }],
    ["a made-up follow-up status", { ...completion, clearedFollowUp: { ...cleared, previousFollowUpStatus: "paused" } }],
    ["a date that isn't one", { ...completion, clearedFollowUp: { ...cleared, previousNextFollowUpAt: "soon" } }],
    ["an id that isn't one", { ...completion, closedActionItemIds: ["1"] }],
    ["more than 500 action items", { ...completion, closedActionItemIds: Array.from({ length: 501 }, () => followUp.id) }],
    ["a field the app never sends", { ...completion, userId: OTHER }],
  ];
  for (const [label, snapshot] of refusals) {
    const { status } = await remind({ action: "reopen", completion: snapshot });
    check(label, status === 400, String(status));
  }
  check("…and none of them reopened it", (await statusOf(followUp.id)) === "done");
  check("500 action items is still an undo", (await undo({ ...completion, closedActionItemIds: Array.from({ length: 500 }, () => followUp.id) })).restored);

  console.log("\nwhat gets counted");
  const recorded = async (name: string) =>
    (await db.select().from(productEvents).where(eq(productEvents.name, name))).filter((e) => e.userId === USER);
  for (let i = 0; i < 80 && !(await recorded("extension_action")).some((e) => !e.properties.ok); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const actions = await recorded("extension_action");
  check(
    "Done is an extension action, and a refused one is ok=false",
    actions.length > 0 && actions.every((e) => e.properties.action === "complete_reminder") && actions.some((e) => e.properties.ok === false),
    JSON.stringify(actions.map((e) => e.properties))
  );
  const completed = await recorded("followup_completed");
  check(
    "…and the reminder counts as completed from the extension",
    completed.length > 0 && completed.every((e) => e.properties.via === "extension"),
    JSON.stringify(completed.map((e) => e.properties.via))
  );

  await cleanup();
  done("smoke-extension-home");
});
