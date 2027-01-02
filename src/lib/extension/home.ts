/**
 * The panel's Home: what's due, and who was touched lately.
 *
 * "Due" is exactly the reminders page's Today view — pending, due on or before the viewer's
 * today — through the same `dueDaySql`, in the same order (`dueOrderSql`), so the panel and
 * /reminders can never disagree about what's due.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, reminders } from "@/db/schema";
import { dueDayOf, resolveTimeZone, ymdInZone } from "@/lib/reminder-due-bucket";
import { dueDaySql, dueOrderSql } from "@/lib/reminders-page-query";
import { surfaceTierLock } from "@/lib/surface-visibility";
import type { HomeResponse } from "./contract";
import { CONTACT_RESULT_COLUMNS } from "./search";

const DUE_LIMIT = 10;
const RECENT_LIMIT = 8;

export async function loadHome(userId: string, rawTz: string | null): Promise<HomeResponse> {
  const tz = resolveTimeZone(rawTz);
  const today = ymdInZone(new Date(), tz);
  const db = await getDb();

  const [due, recentContacts] = await Promise.all([
    loadDue(userId, tz, today),
    // The dashboard's "recently updated" order; the id settles a bulk import's shared instant.
    db
      .select(CONTACT_RESULT_COLUMNS)
      .from(contacts)
      .where(eq(contacts.userId, userId))
      .orderBy(desc(contacts.updatedAt), desc(contacts.id))
      .limit(RECENT_LIMIT),
  ]);

  return { today, ...due, recentContacts };
}

async function loadDue(
  userId: string,
  tz: string,
  today: string
): Promise<Pick<HomeResponse, "dueReminders" | "dueReminderTotal">> {
  if (await surfaceTierLock(userId, "page.reminders")) {
    return { dueReminders: null, dueReminderTotal: 0 };
  }

  const db = await getDb();
  const rows = await db
    .select({
      id: reminders.id,
      title: reminders.title,
      dueDate: reminders.dueDate,
      contactId: contacts.id,
      contactName: contacts.fullName,
      contactPhoto: CONTACT_RESULT_COLUMNS.photoUrl,
      // Counted before the limit, so it is every due reminder and not the ten returned.
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(reminders)
    .leftJoin(contacts, and(eq(contacts.id, reminders.contactId), eq(contacts.userId, userId)))
    .where(
      and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        sql`${dueDaySql(tz)} <= ${today}::date`
      )
    )
    .orderBy(...dueOrderSql(tz, today, true))
    .limit(DUE_LIMIT);

  return {
    dueReminders: rows.map((row) => {
      const day = dueDayOf(row.dueDate, tz);
      return {
        id: row.id,
        title: row.title,
        dueDate: row.dueDate?.toISOString() ?? null,
        overdue: day !== null && day < today,
        contact: row.contactId
          ? { id: row.contactId, fullName: row.contactName ?? "", photoUrl: row.contactPhoto }
          : null,
      };
    }),
    dueReminderTotal: rows[0]?.total ?? 0,
  };
}
