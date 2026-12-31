/**
 * The extension's follow-up: snoozing moves the reminder that is due instead of adding a second
 * one, by the same rule the app uses to pick which, and nobody can move a reminder that isn't
 * theirs or belongs to another contact.
 *
 * Runs against a throwaway PGlite database. Run: npx tsx scripts/smoke-extension-follow-ups.ts
 */
import "./smoke/_env";

import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, reminders, userSettings } from "../src/db/schema";
import { scheduleContactFollowUp } from "../src/lib/extension/follow-ups";
import { ExtensionRouteError } from "../src/lib/extension/http";

const USER = "smoke-follow-ups-user";
const OTHER = "smoke-follow-ups-other";
const DAY = 86_400_000;

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

async function main() {
  const db = await getDb();
  for (const u of [USER, OTHER]) {
    await db.delete(reminders).where(eq(reminders.userId, u));
    await db.delete(contacts).where(eq(contacts.userId, u));
    await db.delete(userSettings).where(eq(userSettings.userId, u));
    await db.insert(userSettings).values({ userId: u });
  }

  const overdue = new Date(Date.now() - 2 * DAY);
  const later = new Date(Date.now() + 20 * DAY);

  /** A contact whose date is overdue, with one pending reminder per title. */
  const person = async (fullName: string, titles: string[], userId = USER) => {
    const [contact] = await db.insert(contacts).values({ userId, fullName, nextFollowUpAt: overdue }).returning();
    const rows = [];
    for (const [i, title] of titles.entries()) {
      const [row] = await db
        .insert(reminders)
        .values({ userId, contactId: contact.id, title, dueDate: i === 0 ? overdue : later, status: "pending" })
        .returning();
      rows.push(row);
    }
    return { id: contact.id, reminders: rows };
  };
  const pending = (contactId: string) =>
    db.query.reminders.findMany({
      where: and(eq(reminders.contactId, contactId), eq(reminders.status, "pending")),
      orderBy: [asc(reminders.dueDate)],
    });
  const clock = async (contactId: string) =>
    (await db.query.contacts.findFirst({ where: eq(contacts.id, contactId) }))!.nextFollowUpAt;
  const snooze = (contactId: string, reminderId?: string, inDays = 7) =>
    scheduleContactFollowUp(USER, { contactId, reminderId, followUp: { inDays } });
  const refusal = async (contactId: string, reminderId: string): Promise<string | null> => {
    try {
      await snooze(contactId, reminderId);
      return null;
    } catch (error) {
      return error instanceof ExtensionRouteError ? error.code : `unexpected: ${String(error)}`;
    }
  };

  const amara = await person("Amara Osei", ["Follow up with Amara"]);
  await snooze(amara.id, amara.reminders[0].id);
  const [moved] = await pending(amara.id);
  check("snoozing by id leaves one reminder", (await pending(amara.id)).length === 1);
  check(
    "it moved seven days, and the contact's date is the same instant",
    Math.round((moved.dueDate!.getTime() - Date.now()) / DAY) === 7 &&
      moved.dueDate!.getTime() === (await clock(amara.id))!.getTime()
  );

  const ben = await person("Ben Adeyemi", ["Follow up with Ben", "Send the deck"]);
  const [followUpBefore, deckBefore] = ben.reminders;
  const byRule = await snooze(ben.id);
  const after = await pending(ben.id);
  const followUp = after.find((r) => r.id === followUpBefore.id)!;
  const deck = after.find((r) => r.id === deckBefore.id)!;
  check(
    "without an id, the 'Follow up with' reminder moves",
    after.length === 2 && byRule.reminderId === followUp.id && followUp.dueDate!.getTime() > Date.now()
  );
  check("and 'Send the deck' stays where it was", deck.dueDate!.getTime() === deckBefore.dueDate!.getTime());

  const cleo = await person("Cleo Marsh", ["Send the deck", "Ask about the role"]);
  await snooze(cleo.id);
  const cleoAfter = await pending(cleo.id);
  check(
    "two unrelated reminders: neither moves, one follow-up is added",
    cleoAfter.length === 3 &&
      cleo.reminders.every((was) => cleoAfter.find((r) => r.id === was.id)!.dueDate!.getTime() === was.dueDate!.getTime())
  );

  const eli = await person("Eli Novak", ["Send the deck"]);
  await db.update(reminders).set({ dueDate: later }).where(eq(reminders.id, eli.reminders[0].id));
  const onlyOne = await snooze(eli.id);
  const eliAfter = await pending(eli.id);
  const eliClock = await clock(eli.id);
  check(
    "their only reminder, due another day: it moves, and so does the person's own date",
    eliAfter.length === 1 &&
      eliAfter[0].dueDate!.getTime() === onlyOne.nextFollowUpAt!.getTime() &&
      eliClock!.getTime() === onlyOne.nextFollowUpAt!.getTime(),
    `answered ${onlyOne.nextFollowUpAt?.toISOString()}, reminder ${eliAfter[0]?.dueDate?.toISOString()}, person ${eliClock?.toISOString()}`
  );

  const dev = await person("Dev Patel", []);
  await snooze(dev.id);
  check("a follow-up date with no reminder behind it gets exactly one", (await pending(dev.id)).length === 1);

  const stranger = await person("Sam Stranger", ["Follow up with Sam"], OTHER);
  check("someone else's reminder is refused", (await refusal(amara.id, stranger.reminders[0].id)) === "not_found");
  const dueBefore = (await clock(amara.id))!.getTime();
  check("another contact's reminder is refused", (await refusal(amara.id, deckBefore.id)) === "not_found");
  check(
    "a refusal writes nothing",
    (await clock(amara.id))!.getTime() === dueBefore &&
      (await pending(amara.id)).length === 1 &&
      (await pending(stranger.id))[0].dueDate!.getTime() === overdue.getTime() &&
      (await pending(ben.id)).find((r) => r.id === deckBefore.id)!.dueDate!.getTime() === later.getTime()
  );

  await snooze(amara.id, amara.reminders[0].id, 365);
  const daysOut = Math.round(((await pending(amara.id))[0].dueDate!.getTime() - Date.now()) / DAY);
  check("a year out is a year out, not 90 days", daysOut === 365, `${daysOut} days`);

  if (failures) {
    console.error(`\nsmoke-extension-follow-ups: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nsmoke-extension-follow-ups: all checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
