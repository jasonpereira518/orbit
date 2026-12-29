/**
 * What the morning message is about: loads the items `pickMorningItems` chooses from, and keeps
 * what has been said (`reminder_mentions`).
 *
 * An item is a reminder, or a person when their follow-up is only a date on them. A reminder at the
 * same instant as its contact's follow-up date is counted as the reminder or as the follow-up
 * depending on the hour, so a follow-up here always goes by the id of the reminder behind it.
 * Otherwise the item mentioned at 8:00 would be a new one by the afternoon.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { interactions, reminderMentions } from "@/db/schema";
import {
  IMPORTANT_TIER,
  dueFollowUpWhereSql,
  dueReminderWhereSql,
  followUpTierSql,
  keptMeetingSql,
  reminderTierSql,
} from "@/lib/due-counts";
import { countsAsTouch, hasHappened } from "@/lib/interaction-provenance";
import { ENCOUNTER_TYPES } from "@/lib/met-contact";
import { MAX_DAYS_LATE, pickMorningItems, type MorningItem } from "@/lib/morning-message/rules";
import { addDaysYmd, dueDayOf, lastDueInstant, ymdInZone } from "@/lib/reminder-due-bucket";
import { dueDaySql } from "@/lib/reminders-page-query";

/** Being in touch this many days before a follow-up was due, or since, answers it. */
const IN_TOUCH_DAYS_BEFORE = 3;
/** Far longer than an item can still be mentioned (`MAX_DAYS_LATE`). */
const KEEP_MENTIONS_DAYS = 30;

type DueRow = {
  id: string;
  contact_id: string | null;
  tier: number;
  at: string;
  /** Of the reminder: what makes it a promise, whose, and when it was made. */
  note_batch_id: string | null;
  category: string | null;
  action_kind: string | null;
  owed_by: string | null;
  said_at: string | null;
  /** The latest time in touch, only for a follow-up with no reminder behind it. */
  touched_at: string | null;
};

export async function loadMorningItems(userId: string, tz: string, now: Date): Promise<MorningItem[]> {
  const db = await getDb();
  const today = ymdInZone(now, tz);
  const oldestDay = addDaysYmd(today, -MAX_DAYS_LATE);
  // The whole day counts as due, for follow-ups too: one booked for 3pm is due at 8:00.
  const dueBy = lastDueInstant(now, tz);
  // A day wide of the limit, whatever the zone; `pickMorningItems` cuts to the exact day.
  const oldestAt = new Date(dueBy.getTime() - (MAX_DAYS_LATE + 2) * 86_400_000).toISOString();

  // The follow-up hides the reminder behind it from the first read, so it speaks for its priority too.
  const followUpTier = sql`least(${followUpTierSql}, behind.tier)`;

  const [dueReminders, dueFollowUps, mentions] = await Promise.all([
    db.execute(sql`
      select reminders.id, reminders.contact_id, ${reminderTierSql} as tier, reminders.due_date as at,
             reminders.note_batch_id, reminders.category, reminders.action_kind, line.owed_by,
             said.interaction_date as said_at, null as touched_at
        from reminders
        left join action_items line on line.id = reminders.action_item_id and line.user_id = ${userId}
        left join interactions said on said.id = reminders.source_interaction_id and said.user_id = ${userId}
       where ${dueReminderWhereSql(userId, tz, today, dueBy)}
         and ${dueDaySql(tz)} >= ${oldestDay}::date
         and ${reminderTierSql} <= ${IMPORTANT_TIER}
         and not ${keptMeetingSql(now)}`),
    db.execute(sql`
      select coalesce(behind.id, contacts.id) as id, contacts.id as contact_id, ${followUpTier} as tier,
             contacts.next_follow_up_at as at, behind.note_batch_id, behind.category, behind.action_kind,
             line.owed_by, said.interaction_date as said_at,
             case when behind.id is null then (
               select max(${interactions.interactionDate}) from interactions
                where ${interactions.userId} = ${userId}
                  and ${interactions.contactId} = contacts.id
                  and (${interactions.interactionType} in ${ENCOUNTER_TYPES} or ${interactions.direction} = 'out')
                  and ${countsAsTouch()}
                  and ${hasHappened()}
                  and ${interactions.interactionDate} <= ${now.toISOString()}::timestamptz
             ) end as touched_at
        from contacts
        left join lateral (
          select reminders.id, reminders.note_batch_id, reminders.category, reminders.action_kind,
                 reminders.source_interaction_id, reminders.action_item_id, ${reminderTierSql} as tier, ${keptMeetingSql(now)} as meeting
            from reminders
           where reminders.user_id = ${userId}
             and reminders.contact_id = contacts.id
             and reminders.status = 'pending'
             and date_trunc('milliseconds', reminders.due_date) = date_trunc('milliseconds', contacts.next_follow_up_at)
           -- The one worded as the follow-up first, then an order that never changes.
           order by (reminders.title = 'Follow up with ' || coalesce(nullif(contacts.preferred_name, ''), contacts.full_name)) desc,
                    reminders.id
           limit 1
        ) behind on true
        left join action_items line on line.id = behind.action_item_id and line.user_id = ${userId}
        left join interactions said on said.id = behind.source_interaction_id and said.user_id = ${userId}
       where ${dueFollowUpWhereSql(userId, dueBy)}
         and contacts.next_follow_up_at >= ${oldestAt}::timestamptz
         and ${followUpTier} <= ${IMPORTANT_TIER}
         and behind.meeting is not true`),
    db
      .select()
      .from(reminderMentions)
      .where(and(eq(reminderMentions.userId, userId), gte(reminderMentions.dueDay, oldestDay))),
  ]);

  const items = [...rowsOf<DueRow>(dueReminders), ...rowsOf<DueRow>(dueFollowUps)].flatMap((row): MorningItem[] => {
    const at = new Date(row.at);
    const dueDay = dueDayOf(at, tz);
    if (!dueDay || inTouch(row, dueDay, tz)) return [];
    return [{ itemId: row.id, contactId: row.contact_id, tier: Number(row.tier), at, dueDay, promisedDay: promisedDay(row, tz, today) }];
  });
  return pickMorningItems(items, mentions, today);
}

/**
 * The day an interaction was on. A bare date is stored at UTC noon and is its UTC date. Not
 * `dueDayOf`: midnight UTC is a real time here, 4pm in California.
 */
function interactionDay(at: string, tz: string): string {
  const date = new Date(at);
  const iso = date.toISOString();
  return iso.endsWith("T12:00:00.000Z") ? iso.slice(0, 10) : ymdInZone(date, tz);
}

function inTouch(row: DueRow, dueDay: string, tz: string): boolean {
  return !!row.touched_at && interactionDay(row.touched_at, tz) >= addDaysYmd(dueDay, -IN_TOUCH_DAYS_BEFORE);
}

/** The day they said they would do it, for a reminder from their notes that is theirs to do. */
function promisedDay(row: DueRow, tz: string, today: string): string | null {
  if (!row.note_batch_id || !row.said_at || row.category === "waiting_on" || row.action_kind === "meet") return null;
  if (row.owed_by === "them") return null;
  const day = interactionDay(row.said_at, tz);
  return day <= today ? day : null;
}

/** Remember that today's message named these, and forget what no later message could ask about. */
export async function recordMentions(userId: string, items: readonly MorningItem[], today: string): Promise<void> {
  if (!items.length) return;
  const db = await getDb();
  await db
    .insert(reminderMentions)
    .values(items.map(({ itemId, dueDay }) => ({ userId, itemId, dueDay, lastDay: today })))
    .onConflictDoUpdate({
      target: [reminderMentions.userId, reminderMentions.itemId, reminderMentions.dueDay],
      set: { times: sql`${reminderMentions.times} + 1`, lastDay: today },
    });
  await db
    .delete(reminderMentions)
    .where(and(eq(reminderMentions.userId, userId), lt(reminderMentions.lastDay, addDaysYmd(today, -KEEP_MENTIONS_DAYS))));
}

/**
 * Ids to put first on Today, as its list names its rows: each item today's message named, plus the
 * person when that reminder is still their follow-up, which the list shows under the person's id.
 * Nobody else's: once the reminder is done, something unmentioned about them must not be lifted.
 */
export async function loadMentionedToday(userId: string, today: string): Promise<string[]> {
  const db = await getDb();
  const result = await db.execute(sql`
    select mentioned.item_id, c.id as contact_id
      from reminder_mentions mentioned
      left join reminders r on r.id = mentioned.item_id and r.user_id = ${userId} and r.status = 'pending'
      left join contacts c on c.id = r.contact_id and c.user_id = ${userId}
        and date_trunc('milliseconds', c.next_follow_up_at) = date_trunc('milliseconds', r.due_date)
     where mentioned.user_id = ${userId} and mentioned.last_day = ${today}`);
  return rowsOf<{ item_id: string; contact_id: string | null }>(result).flatMap((m) =>
    m.contact_id ? [m.item_id, m.contact_id] : [m.item_id]
  );
}
