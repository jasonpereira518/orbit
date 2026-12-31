/**
 * The input boundary of the reminder Server Actions (`src/actions/reminders.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate that `parseInput(schema, …)` runs before an action does anything:
 * the right keys (`strictObject`, so a key the app never sends is refused rather than carried
 * along, the audit H-01 lesson), the right types, bounded arrays and strings, and the closed
 * sets (action kinds, views, sources, touch channels) taken from their own constants.
 *
 * Value-level rules stay where they were and still run after this: the title must not be
 * blank (`requireReminderTitle`), a due date must be a real day (`optionalClientDate`, which
 * names the field in its message), a list must exist and be yours, an Undo snapshot's status
 * must be one the app produces. Those give a person a specific message; this gate only turns
 * a malformed request into the generic one, before any write or rate-limit token.
 *
 * Text ceilings: the reminder writers already TRUNCATE titles and descriptions to their
 * `TEXT_LIMITS` (M-05), so a long paste keeps working exactly as before. The gate refuses
 * only what no form produces, at twice that cap, so a megabyte never reaches the writer.
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import type { ReminderActionKind } from "@/db/schema";
import { boundaryId } from "@/lib/contact-input";
import { writtenInputSchema } from "@/lib/email/action-input";
import { TEXT_LIMITS } from "@/lib/input/text";
import { REMINDER_ACTION_KINDS } from "@/lib/reminder-action-kind";
import { REMINDER_SOURCES, REMINDER_VIEWS } from "@/lib/reminders-page";

/** Most reminders one bulk action (or one bulk Undo) may touch. */
export const BULK_REMINDER_LIMIT = 200;

/**
 * A bulk selection longer than this is refused as malformed. Between `BULK_REMINDER_LIMIT` and
 * here the action still answers with its own "select fewer" message, which a person can act on.
 */
const BULK_IDS_CEILING = BULK_REMINDER_LIMIT * 5;

/** Action items one completion can close, as the snapshot validator has always allowed. */
const MAX_CLOSED_ACTION_ITEMS = 500;

/** The channels "I sent it" can log. */
export const FOLLOW_UP_TOUCH_CHANNELS = ["email", "linkedin_message", "note"] as const;
export type FollowUpTouchChannel = (typeof FOLLOW_UP_TOUCH_CHANNELS)[number];

/** Twice the stored cap: past the writer's truncation, so only absurd payloads are refused. */
const ceiling = (cap: number) => cap * 2;

/** Row ids and list ids: a uuid is 36 characters; generous, but bounded. */
const id = z.string().max(64);
/** A date string as a client sends it (ISO instant or yyyy-mm-dd); the writer checks the value. */
const clientDate = z.string().max(64);
/** An ISO instant inside an Undo snapshot: minted by the server, so it must parse. */
const isoInstant = z
  .string()
  .max(64)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: "Not a timestamp" });
/** A status inside an Undo snapshot; which ones are restorable is the action's own check. */
const status = z.string().max(32);

const actionKind = z.enum(REMINDER_ACTION_KINDS as [ReminderActionKind, ...ReminderActionKind[]]);

export const createReminderInputSchema = z.strictObject({
  contactId: id.nullish(),
  title: z.string().max(ceiling(TEXT_LIMITS.title)),
  description: z.string().max(ceiling(TEXT_LIMITS.description)).nullish(),
  dueDate: clientDate.nullish(),
  reminderType: z.string().max(64).optional(),
  listId: id.nullish(),
  actionKind: actionKind.optional(),
});

export const updateReminderInputSchema = z.strictObject({
  title: z.string().max(ceiling(TEXT_LIMITS.title)).optional(),
  description: z.string().max(ceiling(TEXT_LIMITS.description)).nullable().optional(),
  dueDate: clientDate.nullable().optional(),
  listId: id.nullable().optional(),
  actionKind: actionKind.optional(),
  contactId: id.nullable().optional(),
});

/**
 * `loadRemindersPage` filters. The action has always been lenient about VALUES here (a view it
 * doesn't know shows Today, unknown kinds are dropped) and still is; this bounds the shape.
 * `priority` and `limit` are in `RemindersPageFilters` but ignored by the action.
 */
export const remindersPageFiltersSchema = z.strictObject({
  view: z.enum(REMINDER_VIEWS).nullish(),
  listId: id.nullish(),
  q: z.string().max(1_000).optional(),
  kinds: z.array(actionKind).max(100).optional(),
  sources: z.array(z.enum(REMINDER_SOURCES)).max(100).optional(),
  priority: z.string().max(32).optional(),
  contactId: id.nullish(),
  cursor: z.string().max(2_000).optional(),
  limit: z.number().optional(),
});

export const reminderListPatchSchema = z.strictObject({
  name: z.string().max(TEXT_LIMITS.title).optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(64).nullable().optional(),
});

export const followUpTouchOptionsSchema = z
  .strictObject({
    channel: z.enum(FOLLOW_UP_TOUCH_CHANNELS).optional(),
    notes: z.string().max(ceiling(TEXT_LIMITS.rawNotes)).optional(),
    written: writtenInputSchema,
    chatMessageId: boundaryId.optional(),
  })
  .optional();

/**
 * `confirmSuggestedReminder` (`src/actions/suggested-reminders.ts`): the edits made to a
 * suggestion before accepting it. Every key optional, as a plain confirm sends none. The action
 * still validates the contact and list as the person's own and the day as a real one.
 */
export const suggestedReminderPatchSchema = z
  .strictObject({
    title: z.string().max(ceiling(TEXT_LIMITS.title)).optional(),
    description: z.string().max(ceiling(TEXT_LIMITS.description)).nullable().optional(),
    dueDate: clientDate.optional(),
    contactId: id.nullable().optional(),
    listId: id.nullable().optional(),
    actionKind: actionKind.optional(),
  })
  .optional();

/** `listSuggestedReminders`: which suggestions, and how many (the action clamps it to 1–200). */
export const suggestedReminderListOptionsSchema = z
  .strictObject({
    status: z.enum(["pending", "all"]).optional(),
    limit: z.number().optional(),
  })
  .optional();

// ── Undo snapshots. They come back from the client, so they are input like any other. ──

export const snoozeSnapshotSchema = z.strictObject({
  reminderId: id,
  snoozedTo: isoInstant,
  previousDueDate: isoInstant.nullable(),
  previousStatus: status,
  contactId: id.nullable(),
  previousNextFollowUpAt: isoInstant.nullable(),
  previousFollowUpStatus: status.nullable(),
  previousCompletedAt: isoInstant.nullable().optional(),
});

const clearedFollowUpSchema = z
  .strictObject({
    contactId: id,
    previousNextFollowUpAt: isoInstant,
    previousFollowUpStatus: status.nullable(),
  })
  .optional();

export const completionSnapshotSchema = z.strictObject({
  reminderId: id,
  previousStatus: status,
  closedActionItemIds: z.array(id).max(MAX_CLOSED_ACTION_ITEMS),
  clearedFollowUp: clearedFollowUpSchema,
});

export const dismissSnapshotSchema = z.strictObject({
  reminderId: id,
  previousStatus: status,
  clearedFollowUp: clearedFollowUpSchema,
});

export const clearFollowUpSnapshotSchema = z.strictObject({
  contactId: id,
  previousNextFollowUpAt: isoInstant.nullable(),
  previousFollowUpStatus: status.nullable(),
  completions: z.array(completionSnapshotSchema).max(BULK_REMINDER_LIMIT),
});

/** Undo for "Mark as sent" (`TouchSnapshot`). Its ids go straight into uuid comparisons. */
export const touchSnapshotSchema = z.strictObject({
  interactionId: boundaryId,
  previousLastInteractionAt: isoInstant.nullable(),
  reachedOut: z.strictObject({
    recommendationIds: z.array(boundaryId).max(BULK_REMINDER_LIMIT),
    suggestionIds: z.array(boundaryId).max(BULK_REMINDER_LIMIT),
  }),
  cleared: clearFollowUpSnapshotSchema.extend({ contactId: boundaryId }),
});

export const bulkReminderIdsSchema = z.array(id).max(BULK_IDS_CEILING);

export const bulkReminderOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("done") }),
  z.strictObject({ op: z.literal("snooze"), ymd: z.string().max(32) }),
  z.strictObject({ op: z.literal("delete") }),
  z.strictObject({ op: z.literal("move"), listId: id }),
]);

export const bulkReminderSnapshotSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("done"), items: z.array(completionSnapshotSchema).max(BULK_REMINDER_LIMIT) }),
  z.strictObject({ op: z.literal("snooze"), items: z.array(snoozeSnapshotSchema).max(BULK_REMINDER_LIMIT) }),
  z.strictObject({ op: z.literal("delete"), items: z.array(dismissSnapshotSchema).max(BULK_REMINDER_LIMIT) }),
  z.strictObject({
    op: z.literal("move"),
    items: z
      .array(z.strictObject({ reminderId: id, previousListId: id.nullable() }))
      .max(BULK_REMINDER_LIMIT),
  }),
]);
