import { sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { dayOfDueSql, dueDaySql } from "@/lib/reminders-page-query";
import { lastDueInstant, ymdInZone } from "@/lib/reminder-due-bucket";
import { OWN_REMINDER_AUTHORS, alertableContactSql, alertableReminderSql, ownReminderAuthorsSql } from "@/lib/met-contact";
import { TODAY_LIMIT, TODAY_MEETINGS } from "@/lib/dashboard-today";
import type { ReminderActionKind, ReminderPriority } from "@/db/schema";

/** Which follow-ups are due when the whole of `today` counts: `now` is then the end of the day. */
type WholeDay = { tz: string; today: string };

/**
 * A bare date is midnight UTC, which in the Americas is the evening before. The end of today is
 * past it, so a follow-up's own day has to have come as well.
 */
const dayHasComeSql = (at: SQL, wholeDay?: WholeDay) =>
  wholeDay ? sql` and ${dayOfDueSql(at, wholeDay.tz)} <= ${wholeDay.today}::date` : sql``;

/**
 * Due reminders, as `getDueCounts` counts them: pending, alertable, due on or before `today`
 * by the bucket rule, minus the two kinds the Due follow-ups row already shows for a due
 * contact. Raw `reminders.` names, so it fits any statement that reads the table unaliased.
 */
export function dueReminderWhereSql(userId: string, tz: string, today: string, now: Date, wholeDay?: WholeDay) {
  return sql`reminders.user_id = ${userId}
    and reminders.status = 'pending'
    and ${dueDaySql(tz)} <= ${today}::date
    and ${alertableReminderSql(userId)}
    and not (
      reminders.contact_id is not null
      and exists (
        select 1 from contacts due
         where due.id = reminders.contact_id
           and due.user_id = ${userId}
           and ${alertableContactSql(sql`due.id`, userId)}
           and date_trunc('milliseconds', due.next_follow_up_at) <= ${now.toISOString()}::timestamptz${dayHasComeSql(sql`due.next_follow_up_at`, wholeDay)}
           and (
             reminders.reminder_type = 'generated'
             or (
               due.next_follow_up_at = reminders.due_date
               and reminders.title = 'Follow up with ' || coalesce(nullif(due.preferred_name, ''), due.full_name)
             )
           )
      )
    )`;
}

/** Due follow-ups, as `getDueCounts` counts them: the clock has run out and the contact may alert. */
export function dueFollowUpWhereSql(userId: string, now: Date, wholeDay?: WholeDay) {
  return sql`contacts.user_id = ${userId}
    and contacts.next_follow_up_at <= ${now.toISOString()}::timestamptz${dayHasComeSql(sql`contacts.next_follow_up_at`, wholeDay)}
    and ${alertableContactSql(sql`contacts.id`, userId)}`;
}

/**
 * How much a due item matters, lower first; `IMPORTANT_TIER` and under is what Cosmo names.
 *   0  critical reminder
 *   1  high reminder; a normal one the person wrote themselves (there is no way to set a
 *      priority by hand, so writing it is the signal); follow-up with someone in the inner
 *      circle or marked high priority, or one the person booked themselves (a pending reminder
 *      of theirs, not low, at the same instant as the clock)
 *   2  follow-up in the mid circle or at priority 1
 *   3  everything else: low, and normal ones Orbit made (notes, calendar, generated); outer
 * One definition for the count (`getDueCounts().important`) and the list (`loadTopDue`).
 */
export const IMPORTANT_TIER = 1;
export const reminderTierSql = sql`(case reminders.priority
  when 'critical' then 0
  when 'high' then 1
  when 'normal' then case when reminders.created_by in ${ownReminderAuthorsSql} then 1 else 3 end
  else 3 end)`;
// ponytail: reads the stored tier, which may lag a fresh closeness pass; same read as
// `loadDueFollowUps` when its scores are current.
const closeContactSql = sql`(contacts.closeness_breakdown->>'tier' = 'inner' or contacts.priority_level >= 2)`;
// A day preset writes one instant to the reminder and the clock, and the due list then folds the
// reminder into the follow-up. Without this, what the person set stops mattering once its hour passes.
const ownFollowUpSql = sql`exists (
  select 1 from reminders own_r
   where own_r.user_id = contacts.user_id
     and own_r.contact_id = contacts.id
     and own_r.status = 'pending'
     and own_r.priority <> 'low'
     and own_r.created_by in ${ownReminderAuthorsSql}
     and date_trunc('milliseconds', own_r.due_date) = date_trunc('milliseconds', contacts.next_follow_up_at)
)`;
export const followUpTierSql = sql`(case
  when ${closeContactSql} or ${ownFollowUpSql} then 1
  when contacts.closeness_breakdown->>'tier' = 'mid' or contacts.priority_level = 1 then 2
  else 3 end)`;

/**
 * THE count of what is due, for the dashboard tiles, the bell and the Cosmo chip. Lists keep
 * their own queries; only the numbers come from here.
 *
 *   - `reminders`: `dueReminderWhereSql`. Undated and upcoming are not due.
 *   - `followUps`: `dueFollowUpWhereSql`.
 *   - `important`: of those, the ones at `IMPORTANT_TIER` or under, counted in the same
 *     statement (the pulse reads this, so it must not add a round trip).
 *
 * Reminders use the whole-day rule (anything due today counts, even later today); follow-ups use
 * `<= now` (the clock has run out), as the brief says.
 *
 * The paired contact must itself be alertable, as in the bell's own pairing
 * (`loadNotificationPanel`): otherwise a reminder would be dropped here while its follow-up row
 * is not counted either, and the work would be counted nowhere.
 *
 * Because the pairing is removed from `reminders`, `total = reminders + followUps` never counts
 * one piece of work twice.
 */
export async function getDueCounts(
  userId: string,
  tz: string,
  now: Date = new Date(),
  // For a caller that already holds a handle (the reminders rail, whose smoke runs its own).
  database?: Awaited<ReturnType<typeof getDb>>
): Promise<{ reminders: number; followUps: number; total: number; important: number }> {
  const db = database ?? (await getDb());
  const today = ymdInZone(now, tz);
  const result = await db.execute(sql`
    select r.n as reminders, r.imp as r_imp, f.n as follow_ups, f.imp as f_imp
      from (select count(*)::int as n,
                   (count(*) filter (where ${reminderTierSql} <= ${IMPORTANT_TIER}))::int as imp
              from reminders
             where ${dueReminderWhereSql(userId, tz, today, now)}) r,
           (select count(*)::int as n,
                   (count(*) filter (where ${followUpTierSql} <= ${IMPORTANT_TIER}))::int as imp
              from contacts
             where ${dueFollowUpWhereSql(userId, now)}) f
  `);
  const row = rowsOf<{ reminders: number; follow_ups: number; r_imp: number; f_imp: number }>(result)[0];
  const r = Number(row?.reminders ?? 0);
  const f = Number(row?.follow_ups ?? 0);
  return { reminders: r, followUps: f, total: r + f, important: Number(row?.r_imp ?? 0) + Number(row?.f_imp ?? 0) };
}

export type TopDueItem = {
  kind: "reminder" | "follow_up";
  id: string;
  /** The reminder's title, or the person to follow up with. */
  label: string;
  /** Who it's about, when a reminder names someone. */
  contactName: string | null;
  tier: number;
  /** Why it made the list, in words a voice can say ("high priority", "inner circle"). */
  why: string;
  /** ISO: the reminder's due date, or when the follow-up clock ran out. */
  due: string;
};

const reminderWhy = (priority: string, createdBy: string) =>
  priority === "critical" ? "critical" : priority === "high" ? "high priority" : (OWN_REMINDER_AUTHORS as readonly string[]).includes(createdBy) ? "your reminder" : "lower priority";
const FOLLOW_UP_WHY = ["", "close contact", "mid circle", "outer circle"];
// Tier 1 without being close means the person's own reminder put it there, and Cosmo says this aloud.
const followUpWhy = (tier: number, close: boolean | null) =>
  tier === IMPORTANT_TIER && !close ? "your reminder" : (FOLLOW_UP_WHY[tier] ?? "");

/**
 * The few due things worth saying out loud, most important first: the same items
 * `getDueCounts` counts, ranked by tier, then by how long they've been due. Two reads capped
 * at `limit`, plus the count, so `total - items.length` is honestly "the rest".
 */
export async function loadTopDue(
  userId: string,
  tz: string,
  now: Date = new Date(),
  limit = 3
): Promise<{ items: TopDueItem[]; important: number; total: number }> {
  const db = await getDb();
  const today = ymdInZone(now, tz);
  const [rem, fol, counts] = await Promise.all([
    db.execute(sql`
      select reminders.id, reminders.title, reminders.due_date, reminders.priority, reminders.created_by,
             ${reminderTierSql} as tier,
             coalesce(nullif(c.preferred_name, ''), c.full_name) as contact_name
        from reminders
        left join contacts c on c.id = reminders.contact_id and c.user_id = ${userId}
       where ${dueReminderWhereSql(userId, tz, today, now)}
       order by tier, ${dueDaySql(tz)}, reminders.due_date, reminders.id
       limit ${limit}`),
    db.execute(sql`
      select contacts.id, coalesce(nullif(contacts.preferred_name, ''), contacts.full_name) as name,
             contacts.next_follow_up_at, ${followUpTierSql} as tier, ${closeContactSql} as close
        from contacts
       where ${dueFollowUpWhereSql(userId, now)}
       order by tier, contacts.next_follow_up_at, contacts.id
       limit ${limit}`),
    getDueCounts(userId, tz, now, db),
  ]);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : "");
  const items: TopDueItem[] = [
    ...rowsOf<{ id: string; title: string; due_date: unknown; priority: string; created_by: string; tier: number; contact_name: string | null }>(rem).map(
      (r) => ({
        kind: "reminder" as const,
        id: r.id,
        label: r.title,
        contactName: r.contact_name ?? null,
        tier: Number(r.tier),
        why: reminderWhy(r.priority, r.created_by),
        due: iso(r.due_date),
      })
    ),
    ...rowsOf<{ id: string; name: string; next_follow_up_at: unknown; tier: number; close: boolean | null }>(fol).map((c) => ({
      kind: "follow_up" as const,
      id: c.id,
      label: `Follow up with ${c.name}`,
      contactName: c.name,
      tier: Number(c.tier),
      why: followUpWhy(Number(c.tier), c.close),
      due: iso(c.next_follow_up_at),
    })),
  ]
    .sort((a, b) => a.tier - b.tier || a.due.localeCompare(b.due) || a.id.localeCompare(b.id))
    .slice(0, limit);
  return { items, important: counts.important, total: counts.total };
}

/**
 * A meeting Orbit keeps (a `meet` reminder with a time) that is still to come, or began in the
 * last hour. It is due today by the day rule, but Today shows it as a meeting (`loadTodayMeetings`
 * reads the same window). Raw `reminders.` names, as in `dueReminderWhereSql`.
 */
export function keptMeetingSql(now: Date): SQL {
  const from = new Date(now.getTime() - 3_600_000).toISOString();
  return sql`(reminders.action_kind = 'meet'
    and reminders.due_date >= ${from}::timestamptz
    and (reminders.due_date at time zone 'UTC')::time not in ('00:00:00', '12:00:00'))`;
}

export type TodayDueItem = {
  kind: "reminder" | "follow-up";
  /** The reminder's id, or the contact's for a follow-up. */
  id: string;
  contactId: string | null;
  title: string;
  at: Date;
  /** Only a reminder has these. */
  description: string | null;
  actionKind: ReminderActionKind | null;
  priority: ReminderPriority | null;
  listId: string | null;
  noteBatchId: string | null;
  waitingOnThem: boolean;
};

export type TodayDue = {
  /** The top of the list, one row per person, ranked as `loadTopDue` ranks them. */
  items: TodayDueItem[];
  /** `getDueCounts`' numbers, read here so the dashboard makes one trip for both. */
  reminders: number;
  followUps: number;
  important: number;
  /** Everything due that the list could show, whether it was loaded or not. */
  total: number;
  /** Behind the important ones: different people, and things about nobody. */
  people: number;
  tasks: number;
  /** On a clear day only: the first thing that comes due after now. */
  next: { title: string; at: Date } | null;
  /** The `items` that were asked for first, in list order. */
  first: string[];
};

/**
 * What the dashboard's Today list and headline are built from: the few due things to show, and
 * how many there are in all. One statement, in place of `getDueCounts` there.
 *
 * The tile counts a meeting Orbit keeps (`keptMeetingSql`); the due rows, the headline and
 * "N more" do not.
 *
 * `first` is what the morning message named, by row id: those lead. The message counts the whole
 * day as due, so asked for them this does too, or a 3pm follow-up would be missing at 8:05. Only
 * this day: a row dated tomorrow is neither listed nor counted.
 */
export async function loadTodayDue(
  userId: string,
  tz: string,
  now: Date = new Date(),
  { first = [] }: { first?: readonly string[] } = {}
): Promise<TodayDue> {
  const db = await getDb();
  const today = ymdInZone(now, tz);
  const nowIso = now.toISOString();
  const wholeDay = first.length ? { tz, today } : undefined;
  const dueBy = wholeDay ? lastDueInstant(now, tz) : now;
  const named = first.length ? sql`id in (${sql.join(first.map((id) => sql`${id}`), sql`, `)})` : sql`false`;
  const result = await db.execute(sql`
    with due as (
      select 'reminder' as kind, reminders.id, reminders.contact_id, reminders.due_date as at, ${dueDaySql(tz)} as day,
             ${reminderTierSql} as tier,
             ${keptMeetingSql(now)} as meeting
        from reminders
       where ${dueReminderWhereSql(userId, tz, today, dueBy, wholeDay)}
      union all
      select 'follow-up', contacts.id, contacts.id, contacts.next_follow_up_at,
             (contacts.next_follow_up_at at time zone ${tz})::date, ${followUpTierSql}, false
        from contacts
       where ${dueFollowUpWhereSql(userId, dueBy, wholeDay)}
    ),
    listed as (select *, ${named} as named from due where not meeting),
    top as (
      select * from (
        -- Due the same day: a reminder has its own words, a follow-up only a name.
        select listed.*, row_number() over (
                 partition by coalesce(contact_id, id) order by named desc, tier, day, (kind = 'follow-up'), at, id
               ) as nth
          from listed
      ) each_person
      where nth = 1
      order by named desc, tier, at, id
      limit ${TODAY_LIMIT + TODAY_MEETINGS}
    )
    select
      (select count(*)::int from due where kind = 'reminder') as reminders,
      (select count(*)::int from due where kind = 'follow-up') as follow_ups,
      (select count(*)::int from due where tier <= ${IMPORTANT_TIER}) as important,
      (select count(*)::int from listed) as total,
      (select count(distinct contact_id)::int from listed where tier <= ${IMPORTANT_TIER}) as people,
      (select count(*)::int from listed where tier <= ${IMPORTANT_TIER} and contact_id is null) as tasks,
      (select coalesce(json_agg(json_build_object(
                'kind', top.kind, 'id', top.id, 'contactId', top.contact_id, 'at', top.at,
                'title', coalesce(r.title, 'Follow up with ' || coalesce(nullif(c.preferred_name, ''), c.full_name)),
                'description', r.description, 'actionKind', r.action_kind, 'priority', r.priority, 'listId', r.list_id,
                'noteBatchId', r.note_batch_id, 'waitingOnThem', coalesce(r.category = 'waiting_on', false)
              ) order by top.named desc, top.tier, top.at, top.id), '[]'::json)
         from top
         left join reminders r on top.kind = 'reminder' and r.id = top.id
         left join contacts c on c.id = top.contact_id) as items,
      case when not exists (select 1 from listed) then (
        select json_build_object('title', upcoming.title, 'at', upcoming.at) from (
          (select reminders.title, reminders.due_date as at
             from reminders
            where reminders.user_id = ${userId} and reminders.status = 'pending'
              and reminders.due_date > ${nowIso}::timestamptz
              and ${dueDaySql(tz)} > ${today}::date
              and ${alertableReminderSql(userId)}
            order by reminders.due_date limit 1)
          union all
          (select 'Follow up with ' || coalesce(nullif(contacts.preferred_name, ''), contacts.full_name),
                  contacts.next_follow_up_at
             from contacts
            where contacts.user_id = ${userId}
              and contacts.next_follow_up_at > ${nowIso}::timestamptz
              and ${alertableContactSql(sql`contacts.id`, userId)}
            order by contacts.next_follow_up_at limit 1)
        ) upcoming order by upcoming.at limit 1
      ) end as next
  `);
  type Json<T> = Omit<T, "at"> & { at: string };
  const row = rowsOf<{
    reminders: number; follow_ups: number; important: number; total: number; people: number; tasks: number;
    items: Json<TodayDueItem>[]; next: Json<{ title: string; at: Date }> | null;
  }>(result)[0];
  return {
    items: row.items.map((i) => ({ ...i, at: new Date(i.at) })),
    reminders: Number(row.reminders),
    followUps: Number(row.follow_ups),
    important: Number(row.important),
    total: Number(row.total),
    people: Number(row.people),
    tasks: Number(row.tasks),
    next: row.next && { ...row.next, at: new Date(row.next.at) },
    first: row.items.flatMap((i) => (first.includes(i.id) ? [i.id] : [])),
  };
}
