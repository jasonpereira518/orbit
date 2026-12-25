/**
 * The reminders page's query: filtering, ordering and keyset paging in Postgres.
 *
 * This replaces a `findMany({ limit: 500 })` that filtered and sorted in JS — anyone past
 * 500 reminders silently lost the rest, the same bug the contacts list and the
 * notification panel each had fixed. Takes `db` rather than calling `getDb()` and needs no
 * auth, so `scripts/smoke-reminders-page.ts` exercises this exact SQL.
 *
 * Ordering is a total order ending in `id`, with every element in the same direction,
 * because the cursor is a row-value comparison (see `listContactsPage` for the long form of
 * that rule):
 *   active views: (due day, due instant, id) ascending, undated last
 *   done:         (created_at, id) descending
 * The cursor carries timestamps as Postgres text, not JS Dates: `created_at` has
 * microseconds, and a millisecond-truncated cursor skips rows created in the same
 * millisecond as a page's last row.
 */
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { getDb } from "@/db";
import {
  contacts,
  reminders,
  suggestedReminders,
} from "@/db/schema";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { formatLastTouch } from "@/lib/relative-date";
import { dueDayOf, isDateOnlyDue, ymdInZone } from "@/lib/reminder-due-bucket";
import {
  REMINDERS_PAGE_SIZE,
  reminderViewOf,
  type ReminderRailCounts,
  type ReminderRow,
  type ReminderSource,
  type RemindersPage,
  type RemindersPageFilters,
} from "@/lib/reminders-page";
import { isUuid } from "@/lib/input/ids";

type Db = Awaited<ReturnType<typeof getDb>>;

/** Statuses the Done view shows. (`completed`, a legacy spelling, was migrated in schema v66.) */
const DONE_STATUSES = ["done"];

/**
 * `dueDayOf` in SQL: a date-only value (UTC midnight or noon, exactly) keeps its UTC date;
 * a timed value is read in the viewer's zone. NULL when undated.
 */
export function dueDaySql(tz: string, qualified = false): SQL<string | null> {
  // `qualified` for use inside a select projection (see the cursor columns below).
  const due = qualified ? sql.raw(`"reminders"."due_date"`) : sql`${reminders.dueDate}`;
  return sql<string | null>`(case
    when ${due} is null then null
    when (${due} at time zone 'UTC')::time in ('00:00:00', '12:00:00')
      then (${due} at time zone 'UTC')::date
    else (${due} at time zone ${tz})::date
  end)`;
}

const INFINITE_DAY = sql.raw(`'infinity'::date`);
const INFINITE_TS = sql.raw(`'infinity'::timestamptz`);

type ActiveCursor = { v: "a"; d: string; t: string; id: string };
type DoneCursor = { v: "d"; c: string; id: string };
type Cursor = ActiveCursor | DoneCursor;

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

const PG_DAY = /^(?:\d{4}-\d{2}-\d{2}|infinity)$/;
const PG_TS = /^(?:\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?|infinity)$/;

function decodeCursor(raw: string | undefined, done: boolean): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    // A cursor from the other ordering describes a position that does not exist in this
    // one. Starting over beats silently skipping or repeating reminders.
    if (!parsed || !isUuid(parsed.id)) return null;
    if (done ? parsed.v !== "d" : parsed.v !== "a") return null;
    // Every field is cast in SQL (`::date`, `::timestamptz`, `::uuid`); a tampered or stale
    // cursor whose value fails the cast was a 500. Shape-checked here, it starts over instead.
    // These are Postgres' own text renderings (see `cursorDay`/`cursorDue` below), not ISO.
    if (parsed.v === "a" && (!PG_DAY.test(String(parsed.d)) || !PG_TS.test(String(parsed.t)))) return null;
    if (parsed.v === "d" && !PG_TS.test(String(parsed.c))) return null;
    return parsed as Cursor;
  } catch {
    return null;
  }
}

function escapeLike(q: string) {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function sourceCondition(source: ReminderSource): SQL | undefined {
  switch (source) {
    case "manual":
      return and(eq(reminders.reminderType, "manual"), isNull(reminders.noteBatchId));
    case "notes":
      return or(
        isNotNull(reminders.noteBatchId),
        inArray(reminders.reminderType, ["capture", "post_meeting", "pre_meeting", "extracted_date"])
      );
    case "ai":
      return and(eq(reminders.reminderType, "ai_suggested"), isNull(reminders.noteBatchId));
    case "auto":
      return eq(reminders.reminderType, "generated");
  }
}

/**
 * The WHERE for everything but the cursor. Shared by the page query and its total, so the
 * two can't disagree about what matches.
 */
function filterConditions(
  userId: string,
  filters: RemindersPageFilters,
  inboxId: string | null,
  today: string
): SQL[] {
  const dueDay = dueDaySql(filters.tz);
  const conds: SQL[] = [eq(reminders.userId, userId)];

  if (filters.listId) {
    conds.push(eq(reminders.status, "pending"));
    // Rows written before lists existed (or by paths that never set one) are Inbox rows.
    conds.push(
      filters.listId === inboxId
        ? (or(eq(reminders.listId, filters.listId), isNull(reminders.listId)) as SQL)
        : eq(reminders.listId, filters.listId)
    );
  } else {
    switch (reminderViewOf(filters.view)) {
      case "all":
        conds.push(eq(reminders.status, "pending"));
        break;
      case "today":
        conds.push(eq(reminders.status, "pending"));
        conds.push(sql`${dueDay} <= ${today}::date`);
        break;
      case "upcoming":
        conds.push(eq(reminders.status, "pending"));
        conds.push(sql`${dueDay} > ${today}::date`);
        break;
      case "anytime":
        conds.push(eq(reminders.status, "pending"));
        conds.push(isNull(reminders.dueDate));
        break;
      case "done":
        conds.push(inArray(reminders.status, DONE_STATUSES));
        break;
    }
  }

  const q = filters.q?.trim();
  if (q) {
    const pattern = `%${escapeLike(q.toLowerCase())}%`;
    conds.push(sql`(
      lower(${reminders.title}) like ${pattern}
      or lower(coalesce(${reminders.description}, '')) like ${pattern}
      or lower(coalesce(${contacts.fullName}, '')) like ${pattern}
      or lower(coalesce(${contacts.preferredName}, '')) like ${pattern}
    )`);
  }
  if (filters.kinds?.length) conds.push(inArray(reminders.actionKind, filters.kinds));
  if (filters.priority) conds.push(eq(reminders.priority, filters.priority));
  if (filters.sources?.length) {
    const parts = filters.sources.map(sourceCondition).filter((c): c is SQL => Boolean(c));
    if (parts.length) conds.push(or(...parts) as SQL);
  }
  if (filters.contactId) conds.push(eq(reminders.contactId, filters.contactId));
  return conds;
}

/** The join serves search (contact names) and the row's contact fields in one pass. */
const contactJoinFor = (userId: string) => and(eq(contacts.id, reminders.contactId), eq(contacts.userId, userId));

const rowColumns = (tz: string) => ({
  id: reminders.id,
  title: reminders.title,
  description: reminders.description,
  dueDate: reminders.dueDate,
  status: reminders.status,
  reminderType: reminders.reminderType,
  actionKind: reminders.actionKind,
  origin: reminders.origin,
  confidenceScore: reminders.confidenceScore,
  priority: reminders.priority,
  category: reminders.category,
  timingRationale: reminders.timingRationale,
  importanceReason: reminders.importanceReason,
  listId: reminders.listId,
  contactId: reminders.contactId,
  contactFullName: contacts.fullName,
  contactPreferredName: contacts.preferredName,
  contactEmail: contacts.email,
  contactPhone: contacts.phone,
  contactLastTouch: contacts.lastInteractionAt,
  contactPhoto: clientAvatarUrlSql,
  noteBatchId: reminders.noteBatchId,
  sourceExcerpt: reminders.sourceExcerpt,
  rawDatePhrase: reminders.rawDatePhrase,
  createdAt: reminders.createdAt,
  // Cursor material, exact (see the header comment). Spelled with qualified raw names:
  // a column interpolated into a projection's sql`` loses its table prefix, and with
  // `contacts` joined, an unqualified `created_at` is ambiguous.
  cursorDay: sql<string>`coalesce(${dueDaySql(tz, true)}, ${INFINITE_DAY})::text`,
  cursorDue: sql<string>`coalesce("reminders"."due_date", ${INFINITE_TS})::text`,
  cursorCreated: sql<string>`"reminders"."created_at"::text`,
});

/** One selected row. Spelled out because the Db union hides what `rowColumns` selects. */
type SelectedRow = Pick<
  typeof reminders.$inferSelect,
  | "id" | "title" | "description" | "dueDate" | "status" | "reminderType" | "actionKind" | "origin"
  | "confidenceScore" | "priority" | "category" | "timingRationale" | "importanceReason" | "listId"
  | "contactId" | "noteBatchId" | "sourceExcerpt" | "rawDatePhrase" | "createdAt"
> & {
  contactFullName: string | null;
  contactPreferredName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactLastTouch: Date | null;
  contactPhoto: string | null;
};

function toRow(r: SelectedRow, { tz, inboxId, now }: { tz: string; inboxId: string | null; now: Date }): ReminderRow {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    dueDate: r.dueDate ? r.dueDate.toISOString() : null,
    dueDay: dueDayOf(r.dueDate, tz),
    dueTime:
      r.actionKind === "meet" && r.dueDate && !isDateOnlyDue(r.dueDate)
        ? r.dueDate.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" })
        : null,
    status: r.status,
    reminderType: r.reminderType,
    actionKind: (r.actionKind || "task"),
    origin: (r.origin || "explicit"),
    confidenceScore: r.confidenceScore,
    priority: (r.priority || "normal"),
    category: (r.category || "action_item"),
    timingRationale: r.timingRationale,
    importanceReason: r.importanceReason,
    listId: r.listId ?? inboxId,
    contactId: r.contactId,
    contactName: r.contactId
      ? r.contactPreferredName?.trim() || r.contactFullName || null
      : null,
    contactEmail: r.contactEmail ?? null,
    contactPhone: r.contactPhone ?? null,
    contactLastTouch: r.contactLastTouch ? r.contactLastTouch.toISOString() : null,
    contactLastTouchAgo: r.contactLastTouch ? formatLastTouch(r.contactLastTouch, now) : null,
    contactPhoto: r.contactPhoto ?? null,
    noteBatchId: r.noteBatchId,
    sourceExcerpt: r.sourceExcerpt,
    rawDatePhrase: r.rawDatePhrase,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function queryRemindersPage(
  db: Db,
  userId: string,
  filters: RemindersPageFilters,
  opts: { inboxId: string | null; now?: Date }
): Promise<RemindersPage> {
  const now = opts.now ?? new Date();
  const today = ymdInZone(now, filters.tz);
  const limit = Math.max(1, Math.min(200, filters.limit ?? REMINDERS_PAGE_SIZE));
  const done = !filters.listId && filters.view === "done";
  const dueDay = dueDaySql(filters.tz);

  const conds = filterConditions(userId, filters, opts.inboxId, today);
  const cursor = decodeCursor(filters.cursor, done);
  const todayFirst = !filters.listId && filters.view === "today";
  const todayRank = sql`case when ${dueDay} = ${today}::date then 0 else 1 end`;
  const withCursor = [...conds];
  if (cursor?.v === "a") {
    withCursor.push(sql`(
      ${todayFirst ? sql`${todayRank},` : sql.empty()}
      coalesce(${dueDay}, ${INFINITE_DAY}),
      coalesce(${reminders.dueDate}, ${INFINITE_TS}),
      ${reminders.id}
    ) > (${todayFirst ? sql`${cursor.d === today ? 0 : 1}::int,` : sql.empty()}${cursor.d}::date, ${cursor.t}::timestamptz, ${cursor.id}::uuid)`);
  } else if (cursor?.v === "d") {
    withCursor.push(
      sql`(${reminders.createdAt}, ${reminders.id}) < (${cursor.c}::timestamptz, ${cursor.id}::uuid)`
    );
  }

  const orderBy = done
    ? [sql`${reminders.createdAt} desc`, sql`${reminders.id} desc`]
    : [
        ...(todayFirst ? [todayRank] : []),
        sql`coalesce(${dueDay}, ${INFINITE_DAY}) asc`,
        sql`coalesce(${reminders.dueDate}, ${INFINITE_TS}) asc`,
        sql`${reminders.id} asc`,
      ];

  const contactJoin = contactJoinFor(userId);
  const rowsPromise = db
    .select(rowColumns(filters.tz))
    .from(reminders)
    .leftJoin(contacts, contactJoin)
    .where(and(...withCursor))
    .orderBy(...orderBy)
    // One extra row answers "is there more" without a second count.
    .limit(limit + 1);

  const totalPromise = cursor
    ? Promise.resolve(null)
    : db
        .select({ n: sql<number>`count(*)::int` })
        .from(reminders)
        .leftJoin(contacts, contactJoin)
        .where(and(...conds))
        .then((r) => Number(r[0]?.n ?? 0));

  const [rows, total] = await Promise.all([rowsPromise, totalPromise]);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  const items = page.map((r) => toRow(r, { tz: filters.tz, inboxId: opts.inboxId, now }));

  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor(
            done
              ? { v: "d", c: last.cursorCreated, id: last.id }
              : { v: "a", d: last.cursorDay, t: last.cursorDue, id: last.id }
          )
        : null,
    total,
    today,
  };
}

/**
 * The most overdue reminders, for the card above the list in every view: the rows the All view
 * starts with, as far as those are late.
 */
export async function queryMostOverdue(
  db: Db,
  userId: string,
  opts: { tz: string; inboxId: string | null; limit: number; now?: Date }
): Promise<ReminderRow[]> {
  const now = opts.now ?? new Date();
  const dueDay = dueDaySql(opts.tz);
  const rows = await db
    .select(rowColumns(opts.tz))
    .from(reminders)
    .leftJoin(contacts, contactJoinFor(userId))
    .where(
      and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        sql`${dueDay} < ${ymdInZone(now, opts.tz)}::date`
      )
    )
    .orderBy(sql`${dueDay} asc`, sql`${reminders.dueDate} asc`, sql`${reminders.id} asc`)
    .limit(opts.limit);
  return rows.map((row) => toRow(row, { ...opts, now }));
}

/**
 * The rail's counts, unfiltered by search or chips: they describe the views, not the
 * current result. One statement for the smart views, one for the lists.
 */
export async function queryReminderRailCounts(
  db: Db,
  userId: string,
  opts: { tz: string; inboxId: string | null; now?: Date }
): Promise<{ counts: ReminderRailCounts; pendingByList: Map<string, number> }> {
  const today = ymdInZone(opts.now ?? new Date(), opts.tz);
  const dueDay = dueDaySql(opts.tz);
  const pending = sql`${reminders.status} = 'pending'`;

  const [viewRows, listRows, suggestedRows] = await Promise.all([
    db
      .select({
        all: sql<number>`count(*) filter (where ${pending})::int`,
        today: sql<number>`count(*) filter (where ${pending} and ${dueDay} <= ${today}::date)::int`,
        overdue: sql<number>`count(*) filter (where ${pending} and ${dueDay} < ${today}::date)::int`,
        upcoming: sql<number>`count(*) filter (where ${pending} and ${dueDay} > ${today}::date)::int`,
        anytime: sql<number>`count(*) filter (where ${pending} and ${reminders.dueDate} is null)::int`,
        done: sql<number>`count(*) filter (where ${inArray(reminders.status, DONE_STATUSES)})::int`,
        overdueFromNotes: sql<number>`count(*) filter (where ${overdueFromNotesWhere(userId, opts.tz, today)})::int`,
      })
      .from(reminders)
      .where(eq(reminders.userId, userId)),
    db
      .select({ listId: reminders.listId, n: sql<number>`count(*)::int` })
      .from(reminders)
      .where(and(eq(reminders.userId, userId), eq(reminders.status, "pending")))
      .groupBy(reminders.listId),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(suggestedReminders)
      .where(
        and(eq(suggestedReminders.userId, userId), eq(suggestedReminders.status, "pending"))
      ),
  ]);

  const pendingByList = new Map<string, number>();
  for (const row of listRows) {
    const key = row.listId ?? opts.inboxId;
    if (!key) continue;
    pendingByList.set(key, (pendingByList.get(key) ?? 0) + Number(row.n));
  }

  const v = viewRows[0];
  return {
    counts: {
      all: Number(v?.all ?? 0),
      today: Number(v?.today ?? 0),
      overdue: Number(v?.overdue ?? 0),
      upcoming: Number(v?.upcoming ?? 0),
      anytime: Number(v?.anytime ?? 0),
      done: Number(v?.done ?? 0),
      suggested: Number(suggestedRows[0]?.n ?? 0),
      overdueFromNotes: Number(v?.overdueFromNotes ?? 0),
    },
    pendingByList,
  };
}

/**
 * The backlog the "snooze them all" cleanup acts on: pending, overdue by the bucket rule
 * (`dueDaySql`), from notes (the same predicate as the "From notes" filter), and not
 * critical or high. One WHERE shared by the page's banner count and the action, so the
 * number the banner promises is the number the button moves.
 */
export function overdueFromNotesWhere(userId: string, tz: string, today: string): SQL {
  return and(
    eq(reminders.userId, userId),
    eq(reminders.status, "pending"),
    sql`${dueDaySql(tz)} < ${today}::date`,
    sourceCondition("notes"),
    // "From your notes" has to be honest: calendar-made and meeting reminders are not notes,
    // and anything the person typed themselves is never swept.
    notInArray(reminders.reminderType, ["pre_meeting", "post_meeting"]),
    ne(reminders.createdBy, "calendar_sync"),
    ne(reminders.createdBy, "user"),
    inArray(reminders.priority, ["normal", "low"])
  ) as SQL;
}
