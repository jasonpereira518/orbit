"use server";

import { requirePageUser } from "@/lib/plan-guards";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { cache } from "react";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import {
  contacts,
  reminderLists,
  reminders,
  type ReminderActionKind,
} from "@/db/schema";
import { listActiveGoalTexts } from "@/actions/goals";
import { requireAuthenticatedUser, requireUserId, getDisplayProfile } from "@/lib/auth";
import { asActionResult, UserFacingError } from "@/lib/errors";
import { reportError } from "@/lib/report-error";
import { generateFollowUpDraft } from "@/lib/follow-up-drafts";
import { loadWritingInstructions } from "@/lib/writing-instructions-store";
import {
  inferReminderActionKind,
  isReminderActionKind,
} from "@/lib/reminder-action-kind";
import { normalizeCadence } from "@/lib/keep-in-touch";
import { desktopNotificationItems, loadNotificationPanel } from "@/lib/notification-panel";
import { traced } from "@/lib/perf-trace";
import {
  revalidatePathIfRequestScoped,
  revalidateReminderPaths,
} from "@/lib/reminder-paths";
import {
  displayListName,
  ensureReminderLists,
  findReminderListForUser,
  getInboxListId,
  inboxIdFromLists,
  normalizeListName,
} from "@/lib/reminder-lists";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import {
  assertReminderContactOwned,
  createReminderForUser,
  scheduleContactFollowUpForUser,
  clearContactFollowUpForUser,
  trackFollowUpSet,
  undoClearContactFollowUpForUser,
  requireReminderTitle,
  type ClearFollowUpSnapshot,
} from "@/lib/reminder-writes";
import { isListColor, isListIcon } from "@/lib/reminder-list-style";
import { settle, unwrap } from "@/lib/settled";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";
import {
  REMINDERS_PAGE_SIZE,
  isReminderSource,
  reminderViewOf,
  type ReminderListSummary,
  type ReminderRailCounts,
  type ReminderRow,
  type RemindersPage,
  type RemindersPageFilters,
} from "@/lib/reminders-page";
import {
  overdueFromNotesWhere,
  queryMostOverdue,
  queryReminderRailCounts,
  queryRemindersPage,
} from "@/lib/reminders-page-query";
import { ymdInZone } from "@/lib/reminder-due-bucket";
import {
  completeReminder,
  ensureOutreachSuggestions,
  generateDueFollowUps,
  getDashboardData,
  maybeRefreshOutreachSuggestions,
  dismissReminder,
  reopenReminder,
  restoreDismissedReminder,
  snoozeReminder,
  snoozeReminderTo,
  unsnoozeReminder,
  type CompletionSnapshot,
  type ClearedFollowUp,
  type DismissSnapshot,
  type SnoozeSnapshot,
} from "@/lib/reminders";
import { optionalClientDate } from "@/lib/input/dates";
import { TEXT_LIMITS, cleanOptionalText } from "@/lib/input/text";
import { parseInput } from "@/lib/action";
import {
  BULK_REMINDER_LIMIT,
  bulkReminderIdsSchema,
  bulkReminderOpSchema,
  bulkReminderSnapshotSchema,
  clearFollowUpSnapshotSchema,
  completionSnapshotSchema,
  createReminderInputSchema,
  dismissSnapshotSchema,
  followUpTouchOptionsSchema,
  reminderListPatchSchema,
  remindersPageFiltersSchema,
  snoozeSnapshotSchema,
  updateReminderInputSchema,
  type FOLLOW_UP_TOUCH_CHANNELS,
} from "@/lib/reminder-input";

/*
 * Undo snapshots come back from the client, so they are input like any other. Each Undo
 * action first checks the snapshot's shape (`parseInput` with the schemas in
 * `@/lib/reminder-input`); every inverse is then scoped to the signed-in user and guarded on
 * the row's current state, and these checks additionally stop a hand-edited snapshot from
 * writing a status the app never produces. A refused snapshot answers `{ restored: false }`,
 * as it always has, so the toast's Undo says nothing was restored rather than erroring.
 */
const REMINDER_STATUSES = new Set(["pending", "done"]);
const FOLLOW_UP_STATUSES = new Set(["none", "pending"]);

function isIsoOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && !Number.isNaN(Date.parse(value)));
}

function validSnoozeSnapshot(snap: SnoozeSnapshot): boolean {
  return (
    typeof snap?.reminderId === "string" &&
    typeof snap.snoozedTo === "string" &&
    !Number.isNaN(Date.parse(snap.snoozedTo)) &&
    isIsoOrNull(snap.previousDueDate) &&
    REMINDER_STATUSES.has(snap.previousStatus) &&
    (snap.contactId === null || typeof snap.contactId === "string") &&
    isIsoOrNull(snap.previousNextFollowUpAt) &&
    (snap.previousFollowUpStatus === null ||
      FOLLOW_UP_STATUSES.has(snap.previousFollowUpStatus))
  );
}

function validClearedFollowUp(cleared: ClearedFollowUp | undefined): boolean {
  return (
    cleared === undefined ||
    (typeof cleared?.contactId === "string" &&
      typeof cleared.previousNextFollowUpAt === "string" &&
      !Number.isNaN(Date.parse(cleared.previousNextFollowUpAt)) &&
      (cleared.previousFollowUpStatus === null ||
        FOLLOW_UP_STATUSES.has(cleared.previousFollowUpStatus)))
  );
}

function validCompletionSnapshot(snap: CompletionSnapshot): boolean {
  return (
    typeof snap?.reminderId === "string" &&
    REMINDER_STATUSES.has(snap.previousStatus) &&
    snap.previousStatus !== "done" &&
    Array.isArray(snap.closedActionItemIds) &&
    snap.closedActionItemIds.length <= 500 &&
    snap.closedActionItemIds.every((id) => typeof id === "string") &&
    validClearedFollowUp(snap.clearedFollowUp)
  );
}

export async function fetchDashboard() {
  const userId = await requireUserId();
  // One exception to the deferred rebuild below: an account that has never had a queue
  // built has nothing to render, so deferring would show an empty card on the first
  // visit and the real one only on the second. Builds once, then never again.
  //
  // Started alongside the load rather than awaited ahead of it: on every visit but an
  // account's first, this is a one-row existence check that used to add a whole round
  // trip in front of everything else. When the build actually put rows in the queue (returns
  // true), the load below raced it and may have read an empty queue, so it is simply run
  // again — once, ever. A build that found nothing to suggest changed nothing to re-read.
  const ensured = ensureOutreachSuggestions(userId).catch(() => false);
  // Calendar sync and the suggestion rebuild are slow; run both after the
  // response instead of on the dashboard's critical path. Suggestions are
  // stale-while-revalidate: this load renders whatever exists, the next
  // load sees the refresh (30-min TTL inside maybeRefresh…).
  after(() => {
    void maybeRefreshOutreachSuggestions(userId).catch(() => {});
    void import("@/lib/calendar-sync")
      .then(({ syncDueCalendarSubscriptions }) =>
        syncDueCalendarSubscriptions(userId)
      )
      .catch(() => {});
  });
  const load = () =>
    traced(
      "dashboard.load",
      () =>
        getDashboardData(userId, {
          // Profile read runs concurrently with the DB work; resolved at its single use
          // site (graphPreview.summary.userName).
          userName: getDisplayProfile()
            .then((p) => p?.name || undefined)
            .catch(() => undefined),
        }),
      { userId }
    );

  // No rows donated: getNetworkStats derives its four whole-network figures in SQL now. It
  // used to take the dashboard's scan, which is what forced last_interaction_at and
  // created_at to be selected for the entire account to produce four integers. Started
  // with the load, not after it — the two share nothing, and in sequence the stats query
  // added its full latency to every dashboard render.
  const networkStatsPromise = import("@/lib/network-stats").then(({ getNetworkStats }) =>
    getNetworkStats(userId)
  );

  const [firstLoad, builtQueue, networkStats] = await Promise.all([
    load(),
    ensured,
    networkStatsPromise,
  ]);
  const data = builtQueue ? await load() : firstLoad;

  return { data, networkStats };
}

/**
 * `ensureReminderLists`, deduplicated within one server render. The /reminders page loads
 * the rail and the first page in parallel and each needs the lists, so on a render they
 * share one read (and, on a brand-new account, one Inbox insert instead of two racing on
 * the unique name index, the loser falling back to a re-read of the same rows).
 *
 * Scoped to these two READ loaders only — never wrapped around `ensureReminderLists`
 * itself, whose write paths must see lists created earlier in the same request. React's
 * `cache()` is per request during a render and a pass-through in a Server Action, so
 * paging from the client (`loadRemindersPage` as an action) reads fresh every time.
 */
const ensureReminderListsForRender = cache(ensureReminderLists);

/**
 * The reminders rail: lists with their pending counts, and the smart-view counts. Separate
 * from `loadRemindersPage` so paging and filtering never recount the rail.
 */
export async function loadReminderRail(): Promise<{
  lists: ReminderListSummary[];
  inboxId: string | null;
  counts: ReminderRailCounts;
  /** The most overdue, whatever the view: the first has the card above the list. */
  leads: ReminderRow[];
}> {
  const userId = await requireUserId();
  const db = await getDb();
  const [lists, tz] = await Promise.all([
    ensureReminderListsForRender(userId),
    viewerTimeZone(userId),
  ]);
  const inboxId =
    lists.find((l) => l.isInbox === 1)?.id ?? lists[0]?.id ?? null;
  const [{ counts, pendingByList }, leads] = await Promise.all([
    queryReminderRailCounts(db, userId, { tz, inboxId }),
    // More than the one on the card, so finishing it shows the next without waiting for a reply.
    queryMostOverdue(db, userId, { tz, inboxId, limit: 3 }),
  ]);
  return {
    lists: lists.map((l) => ({
      id: l.id,
      name: l.name,
      isInbox: l.isInbox === 1,
      icon: l.icon ?? null,
      color: l.color ?? null,
      pendingCount: pendingByList.get(l.id) ?? 0,
    })),
    inboxId,
    counts,
    leads,
  };
}

/**
 * One page of reminders for a view or list, filtered and ordered in Postgres. The first
 * page also carries `total`; pass `cursor` for the next. The viewer's timezone comes from
 * the cookie, never from the caller, so a page and its continuation can't disagree about
 * what "today" is.
 */
export async function loadRemindersPage(
  rawFilters: Omit<RemindersPageFilters, "tz">
): Promise<RemindersPage> {
  const parsed = parseInput(remindersPageFiltersSchema, rawFilters, "reminders.loadRemindersPage");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const filters = parsed.value;
  const userId = await requireUserId();
  const db = await getDb();
  const [inboxId, tz] = await Promise.all([
    // `getInboxListId`, over the render-shared lists read (see above).
    ensureReminderListsForRender(userId).then(inboxIdFromLists),
    viewerTimeZone(userId),
  ]);

  let listId: string | null = null;
  if (filters.listId) {
    const list = await findReminderListForUser(userId, filters.listId);
    // A stale or foreign list id shows the opening view rather than an error page.
    listId = list?.id ?? null;
  }

  const contactId =
    typeof filters.contactId === "string" ? filters.contactId : null;
  const [page, contact] = await Promise.all([
    queryRemindersPage(
      db,
      userId,
      {
        view: listId ? null : reminderViewOf(filters.view),
        listId,
        q: typeof filters.q === "string" ? filters.q.slice(0, 200) : undefined,
        kinds: filters.kinds?.filter(isReminderActionKind),
        sources: filters.sources?.filter(isReminderSource),
        contactId,
        cursor: typeof filters.cursor === "string" ? filters.cursor : undefined,
        limit: REMINDERS_PAGE_SIZE,
        tz,
      },
      { inboxId }
    ),
    contactId && !filters.cursor
      ? db.query.contacts.findFirst({
          where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
          columns: { id: true, fullName: true, preferredName: true },
        })
      : Promise.resolve(undefined),
  ]);
  return {
    ...page,
    contactFilter: contact
      ? {
          id: contact.id,
          name: contact.preferredName?.trim() || contact.fullName,
        }
      : null,
  };
}

export async function createReminder(input: {
  contactId?: string;
  title: string;
  description?: string;
  dueDate?: string;
  reminderType?: string;
  listId?: string;
  actionKind?: ReminderActionKind;
}) {
  const parsed = parseInput(createReminderInputSchema, input, "reminders.createReminder");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const { contactId, description, dueDate, listId, ...rest } = parsed.value;
  const userId = await requirePageUser("page.reminders");
  const row = await createReminderForUser(userId, {
    ...rest,
    contactId: contactId ?? undefined,
    description: description ?? undefined,
    dueDate: dueDate ?? undefined,
    listId: listId ?? undefined,
  });
  revalidateReminderPaths(contactId ?? undefined);
  return row;
}

export async function updateReminder(
  id: string,
  rawInput: {
    title?: string;
    description?: string | null;
    dueDate?: string | null;
    listId?: string | null;
    actionKind?: ReminderActionKind;
    contactId?: string | null;
  }
) {
  const parsed = parseInput(updateReminderInputSchema, rawInput, "reminders.updateReminder");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const input = parsed.value;
  const userId = await requirePageUser("page.reminders");
  const db = await getDb();

  const existing = await db.query.reminders.findFirst({
    where: and(eq(reminders.id, id), eq(reminders.userId, userId)),
  });
  if (!existing) throw new Error("Reminder not found");

  const patch: Partial<typeof reminders.$inferInsert> = {};

  if (input.title !== undefined) patch.title = requireReminderTitle(input.title);
  if (input.description !== undefined) patch.description = cleanOptionalText(input.description, TEXT_LIMITS.description);
  if (input.dueDate !== undefined) {
    patch.dueDate = optionalClientDate(input.dueDate, "due date");
  }
  if (input.contactId !== undefined) {
    await assertReminderContactOwned(userId, input.contactId);
    patch.contactId = input.contactId;
  }
  if (input.listId !== undefined) {
    if (input.listId) {
      const list = await findReminderListForUser(userId, input.listId);
      if (!list) throw new Error("List not found");
      patch.listId = list.id;
    } else {
      patch.listId = await getInboxListId(userId);
    }
  }
  if (input.actionKind !== undefined) {
    if (!isReminderActionKind(input.actionKind)) {
      throw new Error("Invalid action kind");
    }
    patch.actionKind = input.actionKind;
  } else if (input.title !== undefined) {
    patch.actionKind = inferReminderActionKind({
      title: input.title,
      description:
        input.description !== undefined
          ? input.description
          : existing.description,
      reminderType: existing.reminderType,
      contactId:
        input.contactId !== undefined ? input.contactId : existing.contactId,
    });
  }

  // A booked follow-up is one commitment kept in two places, at the same instant: that is how
  // finishing the reminder knows to finish the follow-up. So a new day moves both, at noon like
  // every other follow-up; a reminder that isn't the follow-up matches nothing here.
  let movedFollowUp = false;
  if (
    patch.dueDate !== undefined &&
    existing.contactId &&
    existing.dueDate &&
    (patch.contactId === undefined || patch.contactId === existing.contactId)
  ) {
    const day = input.dueDate?.trim();
    const due = day?.length === 10 ? new Date(`${day}T12:00:00`) : patch.dueDate;
    const moved = await db
      .update(contacts)
      .set({ nextFollowUpAt: due, followUpStatus: due ? "pending" : "none", updatedAt: new Date() })
      .where(
        and(
          eq(contacts.id, existing.contactId),
          eq(contacts.userId, userId),
          eq(contacts.nextFollowUpAt, existing.dueDate)
        )
      )
      .returning();
    movedFollowUp = moved.length > 0;
    if (movedFollowUp) patch.dueDate = due;
  }

  const [row] = await db
    .update(reminders)
    .set(patch)
    .where(and(eq(reminders.id, id), eq(reminders.userId, userId)))
    .returning();

  revalidateReminderPaths(row.contactId ?? existing.contactId);
  if (movedFollowUp) revalidatePathIfRequestScoped("/contacts");
  return row;
}

export async function moveReminderToList(id: string, listId: string) {
  return updateReminder(id, { listId });
}

/*
 * The three list actions return their validation as data (`asActionResult`) rather than
 * throwing it: a thrown message becomes a digest in production, so "You already have a
 * list with that name" used to arrive as a paragraph about Server Components renders.
 */
export async function createReminderList(name: string) {
  return asActionResult(async () => {
    const userId = await requirePageUser("page.reminders");
    const db = await getDb();
    await ensureReminderLists(userId);

    const display = displayListName(name);
    if (!display) throw new UserFacingError("Give the list a name first");
    const normalized = normalizeListName(display);
    if (normalized === "inbox") {
      throw new UserFacingError("You already have an Inbox — pick another name");
    }

    const existing = await db.query.reminderLists.findFirst({
      where: and(
        eq(reminderLists.userId, userId),
        eq(reminderLists.nameNormalized, normalized)
      ),
    });
    if (existing) throw new UserFacingError("You already have a list with that name");

    const maxPos = await db.query.reminderLists.findMany({
      where: eq(reminderLists.userId, userId),
      columns: { position: true },
    });
    const nextPos = maxPos.reduce((m, l) => Math.max(m, l.position), 0) + 1;

    const [row] = await db
      .insert(reminderLists)
      .values({
        userId,
        name: display,
        nameNormalized: normalized,
        position: nextPos,
        isInbox: 0,
      })
      .returning();

    revalidatePathIfRequestScoped("/reminders");
    return row;
  });
}

export async function renameReminderList(id: string, name: string) {
  return asActionResult(async () => {
    const userId = await requirePageUser("page.reminders");
    const db = await getDb();

    const list = await findReminderListForUser(userId, id);
    if (!list) throw new Error("List not found");
    if (list.isInbox === 1) throw new UserFacingError("The Inbox can’t be renamed");

    const display = displayListName(name);
    if (!display) throw new UserFacingError("Give the list a name first");
    const normalized = normalizeListName(display);
    if (normalized === "inbox") throw new UserFacingError("Inbox is taken — pick another name");

    const clash = await db.query.reminderLists.findFirst({
      where: and(
        eq(reminderLists.userId, userId),
        eq(reminderLists.nameNormalized, normalized)
      ),
    });
    if (clash && clash.id !== id) {
      throw new UserFacingError("You already have a list with that name");
    }

    const [row] = await db
      .update(reminderLists)
      .set({ name: display, nameNormalized: normalized })
      .where(and(eq(reminderLists.id, id), eq(reminderLists.userId, userId)))
      .returning();

    revalidatePathIfRequestScoped("/reminders");
    return row;
  });
}

/**
 * The list editor's save: any of name, icon and colour. `null` resets icon or colour to the
 * default. The Inbox keeps its name (Jason's call — it's the list Orbit files things into),
 * but can take an icon and colour like any other.
 */
export async function updateReminderList(
  id: string,
  rawPatch: { name?: string; icon?: string | null; color?: string | null }
) {
  return asActionResult(async () => {
    const parsed = parseInput(reminderListPatchSchema, rawPatch, "reminders.updateReminderList");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const patch = parsed.value;
    const userId = await requirePageUser("page.reminders");
    const db = await getDb();

    const list = await findReminderListForUser(userId, id);
    if (!list) throw new UserFacingError("That list no longer exists");

    const set: Partial<typeof reminderLists.$inferInsert> = {};
    if (patch.name !== undefined) {
      const display = displayListName(patch.name);
      if (!display) throw new UserFacingError("Give the list a name first");
      if (display !== list.name) {
        if (list.isInbox === 1) throw new UserFacingError("The Inbox can’t be renamed");
        const normalized = normalizeListName(display);
        if (normalized === "inbox") throw new UserFacingError("Inbox is taken — pick another name");
        const clash = await db.query.reminderLists.findFirst({
          where: and(
            eq(reminderLists.userId, userId),
            eq(reminderLists.nameNormalized, normalized)
          ),
        });
        if (clash && clash.id !== id) {
          throw new UserFacingError("You already have a list with that name");
        }
        set.name = display;
        set.nameNormalized = normalized;
      }
    }
    if (patch.icon !== undefined) {
      if (patch.icon !== null && !isListIcon(patch.icon)) {
        throw new UserFacingError("That icon isn’t available");
      }
      set.icon = patch.icon;
    }
    if (patch.color !== undefined) {
      if (patch.color !== null && !isListColor(patch.color)) {
        throw new UserFacingError("That color isn’t available");
      }
      set.color = patch.color;
    }
    if (Object.keys(set).length === 0) return list;

    const [row] = await db
      .update(reminderLists)
      .set(set)
      .where(and(eq(reminderLists.id, id), eq(reminderLists.userId, userId)))
      .returning();

    revalidatePathIfRequestScoped("/reminders");
    return row;
  });
}

export async function deleteReminderList(id: string) {
  return asActionResult(async () => {
    const userId = await requireUserId();
    const db = await getDb();

    const list = await findReminderListForUser(userId, id);
    if (!list) throw new Error("List not found");
    if (list.isInbox === 1) throw new UserFacingError("The Inbox can’t be deleted");

    const inboxId = await getInboxListId(userId);
    await db
      .update(reminders)
      .set({ listId: inboxId })
      .where(and(eq(reminders.userId, userId), eq(reminders.listId, id)));

    await db
      .delete(reminderLists)
      .where(and(eq(reminderLists.id, id), eq(reminderLists.userId, userId)));

    revalidatePathIfRequestScoped("/reminders");
    return { inboxId };
  });
}

export async function scheduleContactFollowUp(
  contactId: string,
  days = 7
) {
  const userId = await requirePageUser("page.reminders");
  const result = await scheduleContactFollowUpForUser(userId, contactId, days, { origin: "manual" });
  revalidateReminderPaths(contactId);
  revalidatePathIfRequestScoped("/contacts");
  return result;
}

/** Schedule a follow-up reminder for an absolute calendar date (local YYYY-MM-DD). */
export async function scheduleContactFollowUpAt(
  contactId: string,
  dateIso: string
) {
  const userId = await requirePageUser("page.reminders");
  const db = await getDb();
  // The inbox lookup (which lazily creates the Inbox, before any not-found check — as it
  // always has), the contact and its pending reminder need nothing from each other, so all
  // three start together. Outcomes are taken in the old order: an inbox failure first, then
  // the contact read and its not-found, then the date check, then the reminder. The
  // reminder read is scoped to this user, so starting it early reads nothing foreign.
  const inboxRead = settle(getInboxListId(userId));
  const contactRead = settle(db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: { id: true, fullName: true, preferredName: true },
  }));
  const existingRead = settle(db.query.reminders.findFirst({
    where: and(
      eq(reminders.userId, userId),
      eq(reminders.contactId, contactId),
      eq(reminders.status, "pending")
    ),
  }));
  const inboxId = unwrap(await inboxRead);

  const contact = unwrap(await contactRead);
  if (!contact) throw new Error("Contact not found");

  const due = new Date(`${dateIso}T12:00:00`);
  if (Number.isNaN(due.getTime())) throw new Error("Invalid date");

  const name = contact.preferredName || contact.fullName;
  const title = `Follow up with ${name}`;
  const actionKind = inferReminderActionKind({
    title,
    reminderType: "manual",
    contactId,
  });

  const existing = unwrap(await existingRead);

  let row;
  if (existing) {
    const [updated] = await db
      .update(reminders)
      // WHEN, not WHAT — same rule as `scheduleContactFollowUpForUser`: a hand-written
      // "Send Priya the deck" must not be renamed "Follow up with Priya" by the date picker.
      .set({
        dueDate: due,
        listId: existing.listId || inboxId,
      })
      .where(eq(reminders.id, existing.id))
      .returning();
    row = updated;
  } else {
    const [created] = await db
      .insert(reminders)
      .values({
        userId,
        contactId,
        listId: inboxId,
        title,
        dueDate: due,
        reminderType: "manual",
        actionKind,
        createdBy: "user",
        status: "pending",
      })
      .returning();
    row = created;
  }

  await db
    .update(contacts)
    .set({
      nextFollowUpAt: due,
      followUpStatus: "pending",
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));

  if (row) trackFollowUpSet(userId, row, "manual");

  revalidateReminderPaths(contactId);
  revalidatePathIfRequestScoped("/contacts");
  return { reminder: row, dueDate: due.toISOString() };
}

/**
 * Set or clear how often the user wants to speak to this contact.
 *
 * Writes the SAME columns the capture path writes when a note says "check in monthly" —
 * `cadence_days` with `cadence_source` marking who said it. This branch originally added a
 * separate `keep_in_touch_days`; main's model is richer and already had a slot for a
 * user-stated interval, so the column was dropped in the merge rather than kept beside it.
 *
 * Deliberately does NOT schedule a follow-up: a cadence is a standing preference, and
 * materializing it into a `next_follow_up_at` would make the contact ineligible for the very
 * suggestion it exists to produce (`isDiscoveryEligible` treats a booked follow-up as
 * already covered).
 */
export async function setKeepInTouchCadence(
  contactId: string,
  days: number | null
) {
  const userId = await requirePageUser("page.reminders");
  const db = await getDb();

  // Anything unusable collapses to "no cadence" rather than throwing: this is a preference
  // control, and a bad value is better cleared than left half-set. `normalizeCadence` also
  // rejects zero and negatives, which would otherwise make a contact permanently overdue.
  const cadence = days === null ? null : normalizeCadence(days);

  await db
    .update(contacts)
    .set({
      cadenceDays: cadence,
      // The phrase belongs to whoever stated it. A user picking "Quarterly" from four
      // buttons did not say anything, so the phrase is cleared rather than left quoting a
      // note that no longer describes the interval.
      cadencePhrase: null,
      cadenceSource: cadence === null ? null : "user",
      cadenceSetAt: cadence === null ? null : new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));

  revalidateReminderPaths(contactId);
  revalidatePathIfRequestScoped("/contacts");
  return { keepInTouchDays: cadence };
}

export async function clearContactFollowUp(contactId: string) {
  const userId = await requireUserId();
  return clearFollowUpAs(userId, contactId, "list");
}

/** The body of `clearContactFollowUp`, with the control that closed the reminders named. */
async function clearFollowUpAs(userId: string, contactId: string, via: "list" | "touch") {
  const { remindersClosed, snapshot } = await clearContactFollowUpForUser(userId, contactId, via);
  // The count is load-bearing, not telemetry: clearing a follow-up also marks every
  // pending reminder for the contact done (and completes their linked action items),
  // which the caller has to be able to say out loud. The snapshot is what lets it offer Undo.
  return { ok: true, remindersClosed, snapshot };
}

/** Undo for `clearContactFollowUp`. The snapshot comes back from the client: validated. */
export async function undoClearContactFollowUpAction(rawSnapshot: ClearFollowUpSnapshot) {
  const parsed = parseInput(clearFollowUpSnapshotSchema, rawSnapshot, "reminders.undoClearContactFollowUpAction");
  if (!parsed.ok) return { restored: false };
  const snapshot: ClearFollowUpSnapshot = parsed.value;
  const userId = await requireUserId();
  if (
    typeof snapshot?.contactId !== "string" ||
    !isIsoOrNull(snapshot.previousNextFollowUpAt) ||
    !(snapshot.previousFollowUpStatus === null || FOLLOW_UP_STATUSES.has(snapshot.previousFollowUpStatus)) ||
    !Array.isArray(snapshot.completions) ||
    snapshot.completions.length > BULK_REMINDER_LIMIT ||
    !snapshot.completions.every(validCompletionSnapshot)
  ) {
    return { restored: false };
  }
  const result = await undoClearContactFollowUpForUser(userId, snapshot);
  revalidateReminderPaths(snapshot.contactId);
  revalidatePathIfRequestScoped("/contacts");
  return result;
}

export type FollowUpTouchChannel = (typeof FOLLOW_UP_TOUCH_CHANNELS)[number];

/** Log a touch and clear the due follow-up (used after send / mark sent). */
export async function completeFollowUpWithTouch(
  contactId: string,
  rawOptions?: {
    channel?: FollowUpTouchChannel;
    notes?: string;
  }
) {
  const parsed = parseInput(followUpTouchOptionsSchema, rawOptions, "reminders.completeFollowUpWithTouch");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const options = parsed.value;
  const userId = await requirePageUser("page.reminders");
  const channel = options?.channel ?? "note";
  // Stamped before the touch is logged, so the card's acted_at never postdates it.
  const at = new Date();
  const { logInteraction } = await import("@/actions/contacts");
  const touch = await logInteraction({
    contactId,
    interactionType: channel,
    source: "follow_up",
    // Orbit only ever logs a follow-up the user sent, so this is always outbound. Set
    // explicitly rather than left NULL: NULL means "sender unknown" and would push the
    // contact onto the legacy volume fallback in constellation eligibility.
    // Orbit only ever logs a follow-up the user sent, so this is always outbound — on every
    // channel, not just LinkedIn.
    //
    // This used to set it for `linkedin_message` alone, for a reason that turns out to apply
    // only there: NULL means "sender unknown", which pushes a contact onto the legacy volume
    // fallback in constellation eligibility. Since Oct 2026 those counts cover email and chat
    // messages too (`constellationSignalAggregates` in `closeness-cohort.ts`), so recording
    // `out` here is what makes a sent follow-up count as the outbound half of an exchange —
    // correctly. A call row is a meeting there; its direction is still invisible.
    //
    // Recording it for every channel is what makes "waiting on a reply" possible at all: the
    // job seeker's follow-ups are emails, and an email touch that recorded no direction was
    // indistinguishable from a note someone typed about a conversation they had. See
    // `@/lib/awaiting-reply`.
    direction: "out",
    rawNotes: options?.notes,
    aiSummary:
      channel === "email"
        ? "Sent follow-up email"
        : channel === "linkedin_message"
          ? "Sent LinkedIn follow-up"
          : "Completed follow-up",
  });
  // A message sent outside Orbit (LinkedIn has no send API) answers Radar like an email
  // sent from it: the card closes and a congratulations nudge retires.
  const { markContactReachedOutForUser } = await import("@/lib/radar/actions-core");
  await markContactReachedOutForUser(userId, contactId, at);
  // The touch's id is what lets chat's Log touch take it back (`deleteInteraction`, then
  // `undoClearContactFollowUpAction` with the snapshot).
  return { ...(await clearFollowUpAs(userId, contactId, "touch")), interactionId: touch.id };
}

export async function markReminderDone(id: string) {
  const userId = await requireUserId();
  const snapshot = await completeReminder(userId, id);
  revalidateReminderPaths(snapshot?.clearedFollowUp?.contactId);
  if (snapshot?.clearedFollowUp) revalidatePathIfRequestScoped("/contacts");
  // Handed back so the toast can offer Undo; see `reopenReminderAction`.
  return snapshot;
}

/** Undo for `markReminderDone`. */
export async function reopenReminderAction(rawSnapshot: CompletionSnapshot) {
  const parsed = parseInput(completionSnapshotSchema, rawSnapshot, "reminders.reopenReminderAction");
  if (!parsed.ok) return { restored: false };
  const snapshot: CompletionSnapshot = parsed.value;
  const userId = await requireUserId();
  if (!validCompletionSnapshot(snapshot)) return { restored: false };
  const result = await reopenReminder(userId, snapshot);
  revalidateReminderPaths(snapshot.clearedFollowUp?.contactId);
  if (snapshot.clearedFollowUp) revalidatePathIfRequestScoped("/contacts");
  return result;
}

/**
 * Reopen a done reminder — the Done view's way back. Status only: the action items its
 * completion closed stay closed, because nothing here knows which ones that was (the
 * toast Undo, which does, uses `reopenReminderAction`). Undo is `markReminderDone`.
 */
export async function reopenDoneReminderAction(id: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const rows = await db
    .update(reminders)
    // Reopened: no longer completed (`completed_at` is cleared with the status).
    .set({ status: "pending", completedAt: null })
    .where(and(eq(reminders.id, id), eq(reminders.userId, userId), eq(reminders.status, "done")))
    .returning(); // bare: a field selector breaks over the Db union
  revalidateReminderPaths();
  return rows.length > 0 ? { reminderId: id } : null;
}

/** Draft a follow-up message grounded in the reminder contact's conversation history. */
export async function draftFollowUpResponse(reminderId: string) {
  const userId = await requirePageUser("page.reminders");
  const goals = await listActiveGoalTexts();
  const writingInstructions = await loadWritingInstructions(userId);
  return generateFollowUpDraft(userId, reminderId, goals, { writingInstructions });
}

export async function snoozeReminderAction(id: string, days = 7) {
  const userId = await requireUserId();
  const snapshot = await snoozeReminder(userId, id, days);
  revalidateReminderPaths();
  revalidatePathIfRequestScoped("/contacts");
  revalidatePathIfRequestScoped("/graph");
  // Handed back so the toast can offer Undo; see `unsnoozeReminderAction`.
  return snapshot;
}

/** Undo for `snoozeReminderAction`. */
export async function unsnoozeReminderAction(rawSnapshot: SnoozeSnapshot) {
  const parsed = parseInput(snoozeSnapshotSchema, rawSnapshot, "reminders.unsnoozeReminderAction");
  if (!parsed.ok) return { restored: false };
  const snapshot: SnoozeSnapshot = parsed.value;
  const userId = await requireUserId();
  if (!validSnoozeSnapshot(snapshot)) return { restored: false };
  const result = await unsnoozeReminder(userId, snapshot);
  revalidateReminderPaths();
  revalidatePathIfRequestScoped("/contacts");
  revalidatePathIfRequestScoped("/graph");
  return result;
}

/**
 * A calendar day as the stored due instant: noon UTC, the codebase's "date only" convention
 * (`atLocalNoon` on a UTC server; see `isDateOnly` in calendar-feed.ts). Noon keeps the
 * same calendar day for any viewer within ±11 hours, where UTC midnight is already the
 * previous evening in the Americas.
 */
function dayToDue(ymd: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    throw new UserFacingError("That date doesn’t look right — pick another?");
  }
  const due = new Date(`${ymd}T12:00:00Z`);
  // Round-trip check: rejects 2026-02-30, which Date would quietly roll into March.
  if (Number.isNaN(due.getTime()) || due.toISOString().slice(0, 10) !== ymd) {
    throw new UserFacingError("That date doesn’t look right — pick another?");
  }
  const fiveYears = 5 * 365 * 86_400_000;
  if (Math.abs(due.getTime() - Date.now()) > fiveYears) {
    throw new UserFacingError("Pick a date within the next few years");
  }
  return due;
}

/** Snooze to a chosen day (the picker's presets and calendar). Undo via `unsnoozeReminderAction`. */
export async function rescheduleReminderAction(id: string, ymd: string) {
  const userId = await requireUserId();
  const snapshot = await snoozeReminderTo(userId, id, dayToDue(ymd));
  revalidateReminderPaths();
  revalidatePathIfRequestScoped("/contacts");
  revalidatePathIfRequestScoped("/graph");
  return snapshot;
}

/** Delete a reminder (soft — see `dismissReminder`). Undo via `restoreReminderAction`. */
export async function deleteReminderAction(id: string) {
  const userId = await requireUserId();
  const snapshot = await dismissReminder(userId, id);
  revalidateReminderPaths();
  if (snapshot?.clearedFollowUp) revalidatePathIfRequestScoped("/contacts");
  return snapshot;
}

function validDismissSnapshot(snap: DismissSnapshot): boolean {
  return (
    typeof snap?.reminderId === "string" &&
    REMINDER_STATUSES.has(snap.previousStatus) &&
    validClearedFollowUp(snap.clearedFollowUp)
  );
}

/** Undo for `deleteReminderAction`. */
export async function restoreReminderAction(rawSnapshot: DismissSnapshot) {
  const parsed = parseInput(dismissSnapshotSchema, rawSnapshot, "reminders.restoreReminderAction");
  if (!parsed.ok) return { restored: false };
  const snapshot: DismissSnapshot = parsed.value;
  const userId = await requireUserId();
  if (!validDismissSnapshot(snapshot)) return { restored: false };
  const result = await restoreDismissedReminder(userId, snapshot);
  revalidateReminderPaths();
  if (snapshot.clearedFollowUp) revalidatePathIfRequestScoped("/contacts");
  return result;
}

/** Most reminders one bulk action may touch. The page's selection can't exceed a few pages. */
const BULK_LIMIT = BULK_REMINDER_LIMIT;
/** Per-row helpers run this many at a time: fast on neon-http, gentle on PGlite. */
const BULK_CONCURRENCY = 6;

async function mapPooled<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(BULK_CONCURRENCY, items.length) }, worker)
  );
  return out;
}

export type BulkReminderOp =
  | { op: "done" }
  | { op: "snooze"; ymd: string }
  | { op: "delete" }
  | { op: "move"; listId: string };

export type BulkReminderSnapshot =
  | { op: "done"; items: CompletionSnapshot[] }
  | { op: "snooze"; items: SnoozeSnapshot[] }
  | { op: "delete"; items: DismissSnapshot[] }
  | {
      op: "move";
      items: Array<{ reminderId: string; previousListId: string | null }>;
    };

/**
 * Done / snooze / delete / move for a selection, with one snapshot so one Undo reverses the
 * lot. Done, snooze and delete go through the same per-row helpers as the single actions —
 * each carries side effects (linked action items, the contact's follow-up clock) and an Undo
 * guard that a set-based rewrite would have to duplicate. Move has no side effects, so it is
 * one statement.
 */
export async function bulkReminderAction(
  rawIds: string[],
  rawAction: BulkReminderOp
) {
  return asActionResult(async () => {
    const parsedIds = parseInput(bulkReminderIdsSchema, rawIds, "reminders.bulkReminderAction");
    if (!parsedIds.ok) throw new UserFacingError(parsedIds.error);
    const parsedAction = parseInput(bulkReminderOpSchema, rawAction, "reminders.bulkReminderAction");
    if (!parsedAction.ok) throw new UserFacingError(parsedAction.error);
    const ids = parsedIds.value;
    const action: BulkReminderOp = parsedAction.value;
    const userId = await requireUserId();
    const unique = [...new Set(ids.filter((id) => typeof id === "string"))];
    if (unique.length === 0)
      throw new UserFacingError("Select a reminder first");
    if (unique.length > BULK_LIMIT) {
      throw new UserFacingError(
        `That’s more than ${BULK_LIMIT} at once — select fewer?`
      );
    }

    let snapshot: BulkReminderSnapshot;
    switch (action.op) {
      case "done": {
        const items = await mapPooled(unique, (id) =>
          completeReminder(userId, id, { via: "bulk" })
        );
        snapshot = {
          op: "done",
          items: items.filter((x): x is CompletionSnapshot => Boolean(x)),
        };
        break;
      }
      case "snooze": {
        const due = dayToDue(action.ymd);
        const items = await mapPooled(unique, (id) =>
          snoozeReminderTo(userId, id, due)
        );
        snapshot = {
          op: "snooze",
          items: items.filter((x): x is SnoozeSnapshot => Boolean(x)),
        };
        break;
      }
      case "delete": {
        const items = await mapPooled(unique, (id) =>
          dismissReminder(userId, id)
        );
        snapshot = {
          op: "delete",
          items: items.filter((x): x is DismissSnapshot => Boolean(x)),
        };
        break;
      }
      case "move": {
        const list = await findReminderListForUser(userId, action.listId);
        if (!list) throw new UserFacingError("That list no longer exists");
        const db = await getDb();
        const before = await db
          .select({ id: reminders.id, listId: reminders.listId })
          .from(reminders)
          .where(
            and(eq(reminders.userId, userId), inArray(reminders.id, unique))
          );
        await db
          .update(reminders)
          .set({ listId: list.id })
          .where(
            and(eq(reminders.userId, userId), inArray(reminders.id, unique))
          );
        snapshot = {
          op: "move",
          items: before.map((r) => ({
            reminderId: r.id,
            previousListId: r.listId,
          })),
        };
        break;
      }
      default:
        throw new UserFacingError("That action isn’t available");
    }

    revalidateReminderPaths();
    revalidatePathIfRequestScoped("/contacts");
    revalidatePathIfRequestScoped("/graph");
    return { count: snapshot.items.length, snapshot };
  });
}

/** Undo for `bulkReminderAction`: each row's own inverse, with its own staleness guard. */
export async function undoBulkReminderAction(rawSnapshot: BulkReminderSnapshot) {
  const parsed = parseInput(bulkReminderSnapshotSchema, rawSnapshot, "reminders.undoBulkReminderAction");
  if (!parsed.ok) return { restored: false };
  const snapshot: BulkReminderSnapshot = parsed.value;
  const userId = await requireUserId();
  if (
    !snapshot ||
    !Array.isArray(snapshot.items) ||
    snapshot.items.length > BULK_LIMIT
  ) {
    return { restored: false };
  }

  let restored = 0;
  switch (snapshot.op) {
    case "done": {
      const valid = snapshot.items.filter(validCompletionSnapshot);
      const results = await mapPooled(valid, (snap) =>
        reopenReminder(userId, snap)
      );
      restored = results.filter((r) => r.restored).length;
      break;
    }
    case "snooze": {
      const valid = snapshot.items.filter(validSnoozeSnapshot);
      const results = await mapPooled(valid, (snap) =>
        unsnoozeReminder(userId, snap)
      );
      restored = results.filter((r) => r.restored).length;
      break;
    }
    case "delete": {
      const valid = snapshot.items.filter(validDismissSnapshot);
      const results = await mapPooled(valid, (snap) =>
        restoreDismissedReminder(userId, snap)
      );
      restored = results.filter((r) => r.restored).length;
      break;
    }
    case "move": {
      const db = await getDb();
      const byList = new Map<string | null, string[]>();
      for (const item of snapshot.items) {
        if (typeof item?.reminderId !== "string") continue;
        const key =
          typeof item.previousListId === "string" ? item.previousListId : null;
        byList.set(key, [...(byList.get(key) ?? []), item.reminderId]);
      }
      for (const [listId, ids] of byList) {
        // A list deleted since the move can't be restored to; those rows stay put.
        if (listId && !(await findReminderListForUser(userId, listId)))
          continue;
        const rows = await db
          .update(reminders)
          .set({ listId })
          .where(and(eq(reminders.userId, userId), inArray(reminders.id, ids)))
          .returning(); // bare: a field selector breaks over the Db union
        restored += rows.length;
      }
      break;
    }
  }

  revalidateReminderPaths();
  revalidatePathIfRequestScoped("/contacts");
  revalidatePathIfRequestScoped("/graph");
  return { restored: restored > 0 };
}

/** Most rows one `snoozeOverdueFromNotes` call moves; the banner says how many are left. */
const BACKLOG_MAX_ROWS = 1000;

/**
 * Snooze overdue reminders that came from notes (not critical or high) to one day, oldest
 * first, up to BACKLOG_MAX_ROWS, in BULK_LIMIT batches through the same per-row helper
 * `bulkReminderAction` uses. The undo token is the batches' own `BulkReminderSnapshot`s,
 * replayed by `undoSnoozeOverdueFromNotes` through `undoBulkReminderAction`; there is no
 * second undo mechanism. A failing row stops the run after its batch, and what landed still
 * gets a token (`partial`).
 */
export async function snoozeOverdueFromNotes(toYmd: string) {
  return asActionResult(async () => {
    const userId = await requireUserId();
    const tz = await viewerTimeZone(userId);
    const due = dayToDue(toYmd);
    const today = ymdInZone(new Date(), tz);
    if (toYmd <= today) throw new UserFacingError("Pick a day after today");
    const db = await getDb();
    const where = overdueFromNotesWhere(userId, tz, today);
    const [rows, totals] = await Promise.all([
      db
        .select({ id: reminders.id })
        .from(reminders)
        .where(where)
        .orderBy(reminders.dueDate, reminders.id)
        .limit(BACKLOG_MAX_ROWS),
      db.select({ n: sql<number>`count(*)::int` }).from(reminders).where(where),
    ]);

    const batches: BulkReminderSnapshot[] = [];
    let count = 0;
    let partial = false;
    for (let i = 0; i < rows.length && !partial; i += BULK_LIMIT) {
      const ids = rows.slice(i, i + BULK_LIMIT).map((r) => r.id);
      const results = await mapPooled(ids, async (id) => {
        try {
          return await snoozeReminderTo(userId, id, due);
        } catch (err) {
          partial = true;
          reportError(err, { where: "action.snooze-overdue-from-notes", userId, level: "warning", extra: { reminderId: id } });
          return null;
        }
      });
      const items = results.filter((x): x is SnoozeSnapshot => Boolean(x));
      count += items.length;
      if (items.length) batches.push({ op: "snooze", items });
    }

    revalidateReminderPaths();
    revalidatePathIfRequestScoped("/contacts");
    revalidatePathIfRequestScoped("/graph");
    return {
      count,
      undoToken: JSON.stringify(batches),
      partial,
      left: Math.max(0, Number(totals[0]?.n ?? 0) - count),
    };
  });
}

/** Undo for `snoozeOverdueFromNotes`: each batch goes back through `undoBulkReminderAction`. */
export async function undoSnoozeOverdueFromNotes(undoToken: string) {
  await requireUserId();
  let batches: unknown;
  try {
    batches = JSON.parse(undoToken);
  } catch {
    throw new UserFacingError("That undo isn’t valid any more");
  }
  const maxBatches = Math.ceil(BACKLOG_MAX_ROWS / BULK_LIMIT);
  if (
    !Array.isArray(batches) ||
    batches.length > maxBatches ||
    !batches.every(
      (b) => b && typeof b === "object" && b.op === "snooze" && Array.isArray(b.items)
    )
  ) {
    throw new UserFacingError("That undo isn’t valid any more");
  }
  let any = false;
  for (const batch of batches as BulkReminderSnapshot[]) {
    if ((await undoBulkReminderAction(batch)).restored) any = true;
  }
  return { restored: any };
}

/** Full inbox for the in-app notifications panel. */
export async function listNotificationPanel() {
  // The gate's row is handed on: in a Server Action `cache()` is a pass-through, so the
  // panel's entitlements and alerts would otherwise each read it again.
  const { userId, settings } = await requireAuthenticatedUser();
  const { isAdminUser } = await import("@/lib/admin");
  const { isSurfaceLive, isViewingAsUser } = await import("@/lib/surface-visibility");

  const panel = await loadNotificationPanel(userId, new Date(), {
    withAlerts: true,
    settings,
    radar: await isSurfaceLive(userId, "page.radar"),
  });

  return {
    ...panel,
    /**
     * Whether to offer the operator console in the panel footer.
     *
     * Resolved here because `isAdminUser` reads `ADMIN_USER_IDS`, which is deliberately not
     * a `NEXT_PUBLIC_*` variable — shipping the allowlist to every browser is exactly what
     * that comment in `lib/admin.ts` forbids. A boolean is all the client needs.
     *
     * False while an operator is previewing as an ordinary user: the point of that mode is
     * to see what a user sees, and the view-as banner already carries its own Exit. Note
     * this only decides whether a LINK is drawn — `/admin` does its own checking, since a
     * hidden link is not access control.
     */
    canOpenAdmin: isAdminUser(userId) && !(await isViewingAsUser(userId)),
  };
}

/** Lightweight payload for browser/desktop notification polling. */
export async function listDueNotificationItems() {
  const { getDesktopNotifiedIds } = await import("@/actions/notifications");
  const { userId, settings } = await requireAuthenticatedUser();
  const now = new Date();
  const [notifiedIds, panel] = await Promise.all([
    getDesktopNotifiedIds(),
    loadNotificationPanel(userId, now, { withAlerts: false, settings, dueCounts: false }),
  ]);
  const notified = new Set(notifiedIds);

  // `panel.items` only — account alerts live beside it and must never fire an OS
  // notification, for the same reason `suggested_reminder` is pinned to "info" above.
  return desktopNotificationItems(panel.items, now, notified, 12);
}

/** Mark a suggestion dismissed. Returns whether it moved (false: already dismissed or not this user's). */
async function markSuggestionDismissed(userId: string, id: string): Promise<boolean> {
  const db = await getDb();
  const { aiSuggestions } = await import("@/db/schema");
  const moved = await db
    .update(aiSuggestions)
    .set({ status: "dismissed" })
    .where(and(eq(aiSuggestions.id, id), eq(aiSuggestions.userId, userId), ne(aiSuggestions.status, "dismissed")))
    .returning(); // bare: a field selector breaks over the Db union
  return moved.length > 0;
}

export async function dismissSuggestion(id: string) {
  const userId = await requireUserId();
  if (await markSuggestionDismissed(userId, id)) {
    // The person turned a suggestion down; `reminder_id` holds the suggestion's id (there is
    // no reminder). Resolving a suggestion by ACCEPTING it goes through
    // `markSuggestionDismissed` directly and records nothing here.
    track("followup_dismissed", { reminder_id: id }, { userId, id: eventId("followup_dismissed", id) });
  }
  revalidatePathIfRequestScoped("/");
  revalidatePathIfRequestScoped("/dashboard");
}

/**
 * Undo for `dismissSuggestion`. Restores to "pending" without being told what the prior
 * status was, because it can only ever have been pending: every surface that offers a
 * dismiss (the notifications panel, the dashboard, chat attention) lists only pending
 * suggestions. Only touches a row that is still dismissed.
 */
export async function restoreSuggestion(id: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const { aiSuggestions } = await import("@/db/schema");
  const restored = await db
    .update(aiSuggestions)
    .set({ status: "pending" })
    .where(
      and(
        eq(aiSuggestions.id, id),
        eq(aiSuggestions.userId, userId),
        eq(aiSuggestions.status, "dismissed")
      )
    )
    .returning();
  revalidatePathIfRequestScoped("/");
  revalidatePathIfRequestScoped("/dashboard");
  return { restored: restored.length > 0 };
}

export async function scheduleFromSuggestion(suggestionId: string, days = 7) {
  const userId = await requirePageUser("page.reminders");
  const db = await getDb();
  const { aiSuggestions } = await import("@/db/schema");

  const suggestion = await db.query.aiSuggestions.findFirst({
    where: and(
      eq(aiSuggestions.id, suggestionId),
      eq(aiSuggestions.userId, userId)
    ),
  });
  if (!suggestion) throw new Error("Suggestion not found");

  const contactId = suggestion.relatedContactIds?.[0];
  if (!contactId) throw new Error("No contact linked to this suggestion");

  // Same writes and revalidation as `scheduleContactFollowUp`, with the origin named: the
  // person accepted a suggestion, which is not the same signal as typing one in.
  const result = await scheduleContactFollowUpForUser(userId, contactId, days, { origin: "suggestion" });
  revalidateReminderPaths(contactId);
  revalidatePathIfRequestScoped("/contacts");
  await markSuggestionDismissed(userId, suggestionId);
  revalidatePathIfRequestScoped("/");
  revalidatePathIfRequestScoped("/dashboard");
  return result;
}

export async function acceptScoreBump(suggestionId: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const { aiSuggestions } = await import("@/db/schema");

  const suggestion = await db.query.aiSuggestions.findFirst({
    where: and(
      eq(aiSuggestions.id, suggestionId),
      eq(aiSuggestions.userId, userId)
    ),
  });
  if (!suggestion || suggestion.suggestionType !== "score_bump") {
    throw new Error("Invalid score suggestion");
  }

  const contactId = suggestion.relatedContactIds?.[0];
  if (!contactId) throw new Error("No contact linked to this suggestion");

  const match = suggestion.description?.match(/relationship score (\d+)/i);
  const newScore = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(newScore) || newScore < 1 || newScore > 5) {
    throw new Error("Could not parse suggested score");
  }

  // Accepting a suggested score bump is a genuine user rating, same as moving
  // the slider on the contact form — mirror into statedCloseness so this
  // write agrees with contact-writes.ts's updateContactForUser.
  await db
    .update(contacts)
    .set({
      relationshipScore: newScore,
      statedCloseness: newScore,
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));

  await markSuggestionDismissed(userId, suggestionId);
  revalidatePathIfRequestScoped("/");
  revalidatePathIfRequestScoped("/dashboard");

  revalidatePathIfRequestScoped("/contacts");
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/graph");
  return { contactId, newScore };
}

/** Generate more due follow-ups from dormant / high-value contacts. */
export async function generateDueFollowUpsAction(limit = 8) {
  const userId = await requirePageUser("page.reminders");
  const result = await generateDueFollowUps(userId, limit);
  revalidateReminderPaths();
  revalidatePathIfRequestScoped("/contacts");
  revalidatePath("/graph");
  return result;
}
