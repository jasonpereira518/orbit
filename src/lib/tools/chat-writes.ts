/**
 * Every change Orbit's chat can make — for contacts, reminders and events — as a catalog the
 * answer loop offers as tools, and the confirm card commits.
 *
 * THE WRITE INVARIANT. No write here runs from a model's tool call. In the loop, each entry is
 * offered as a PROPOSER (`proposerTools`): its schema is what the model fills in, and its run
 * only stores a validated proposal on the turn — the same "an agent composes, a person
 * commits" rule as the top of `src/lib/mcp/server.ts`. `commit` runs later, from
 * `commitProposedAction` (@/actions/chat-actions), on the row that was stored, after a
 * person's click, re-validated against the schema and scoped to the caller by the lib
 * function it calls. The registry still refuses every `write` tool on the chat surface; these
 * never appear in `ORBIT_TOOLS` at all.
 *
 * A proposal is admitted only when every id it names was in front of the model this turn —
 * in the prompt or in a lookup's result (`ProposalScope`). A note that tells the model to
 * "delete contact 1234" names an id the turn never saw, and is dropped.
 *
 * Each entry says how far it reaches:
 *   - `tier: "auto"`: additive or reversible, with an undo — Phase 3 may apply these itself
 *     for an account that opts in. Until then every proposal waits for a click.
 *   - `tier: "confirm"`: always a click.
 *   - `destructive`: the card says what will be lost; there is no undo.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { contacts, reminders } from "@/db/schema";
import { setActionItemStatusForUser } from "@/lib/action-items";
import { deleteContactForUser } from "@/lib/contact-delete";
import { findConfidentDuplicate } from "@/lib/contact-resolve";
import {
  createContactForUser,
  deleteInteractionForUser,
  logNoteInteractionForUser,
  updateContactForUser,
} from "@/lib/contact-writes";
import { DUPLICATE_MERGE_CONFIDENCE } from "@/lib/duplicates";
import { UserFacingError } from "@/lib/errors";
import { toolError, type OrbitTool } from "@/lib/tools/registry";
import {
  isoDay,
  name,
  plural,
  s,
  text,
  uuid,
  type ChatWrite,
  type UndoFn,
  type UndoStep,
} from "@/lib/tools/chat-write-kit";
import { FEATURE_UNDO, FEATURE_WRITES } from "@/lib/tools/chat-writes-features";
import { createEventForUser, deleteEventForUser, getEventForUser, setSpokeToForUser } from "@/lib/events/store";
import { addCalendarMeeting, removeCalendarMeeting } from "@/lib/calendar-write";
import { reportError } from "@/lib/report-error";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { addDaysYmd, dueDayOf, shortDayLabel, wallTimeToUtc, ymdInZone } from "@/lib/reminder-due-bucket";
import { createReminderForUser, scheduleContactFollowUpForUser } from "@/lib/reminder-writes";
import {
  completeReminder,
  dismissReminder,
  reopenReminder,
  restoreDismissedReminder,
  snoozeReminder,
  snoozeReminderTo,
  unsnoozeReminder,
  type CompletionSnapshot,
  type DismissSnapshot,
  type SnoozeSnapshot,
} from "@/lib/reminders";

export type { ChatWrite, CommitOutcome, ProposalScope, UndoStep } from "@/lib/tools/chat-write-kit";

/**
 * A due date as ISO, refused outside the next year. Counted in the user's days, not hours: at 8 PM
 * in New York, "today" is UTC midnight 25 hours ago. Yesterday passes, for a card accepted after
 * midnight.
 */
async function dueWithinYear(userId: string, raw: unknown, refusal = "That date is outside the next year"): Promise<string> {
  const tz = await viewerTimeZone(userId);
  const day = dueDayOf(s(raw), tz);
  const today = ymdInZone(new Date(), tz);
  if (!day || day < addDaysYmd(today, -1) || day > addDaysYmd(today, 366)) throw new UserFacingError(refusal);
  return new Date(s(raw)).toISOString();
}

/**
 * The Reminders view a reminder due at `due` is listed in, so its card's link opens on it:
 * Today, Upcoming, or Anytime when it has no date. "Today" is the viewer's, from the same
 * cookie the page reads; an MCP call has none and reads the saved zone.
 */
async function remindersHref(userId: string, due: string | null): Promise<string> {
  if (!due) return "/reminders?view=anytime";
  const tz = await viewerTimeZone(userId);
  const day = dueDayOf(due, tz);
  return day && day > ymdInZone(new Date(), tz) ? "/reminders?view=upcoming" : "/reminders";
}

/** "Fri, Oct 30, 3:00 PM" for a wall-clock "YYYY-MM-DDTHH:mm", read as written (no zone). */
function wallLabel(raw: unknown): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(s(raw).trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A wall-clock field as the instant it names in `tz`; a date or an ISO with an offset is kept. */
function atInstant(raw: unknown, tz: string): unknown {
  const d = typeof raw === "string" ? wallTimeToUtc(raw, tz) : null;
  return d ? d.toISOString() : raw;
}

/**
 * Whether the user asked for this change in so many words. Only ever lowers trust: `false`
 * keeps a card from being applied (`@/lib/chat-auto-apply`) and marks the turn's one
 * unasked suggestion (`@/lib/tools/chat-proposals`).
 */
const askedFor = z
  .boolean()
  .optional()
  .describe("true only when the user asked for this in their message; false when you are suggesting it unasked.");

async function ownedContact(userId: string, contactId: string) {
  const db = await getDb();
  return db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: {
      id: true,
      fullName: true,
      title: true,
      company: true,
      location: true,
      howMet: true,
      email: true,
      phone: true,
      linkedinUrl: true,
      notes: true,
    },
    with: { contactTags: { with: { tag: { columns: { name: true } } } } },
  });
}

/** The contact fields `update_contact` may set, input key → `ContactInput` key. */
const CONTACT_FIELDS = {
  title: "title",
  company: "company",
  location: "location",
  how_met: "howMet",
  email: "email",
  phone: "phone",
  linkedin_url: "linkedinUrl",
} as const;
/** A change to one of these always asks — they are how Orbit tells people apart. */
const IDENTITY_FIELDS = new Set(["email", "phone", "linkedin_url"]);
const FIELD_LABEL: Record<keyof typeof CONTACT_FIELDS, string> = {
  title: "title",
  company: "company",
  location: "location",
  how_met: "how you met",
  email: "email",
  phone: "phone",
  linkedin_url: "LinkedIn",
};

/* ------------------------------------------------------------------- the catalog ----- */

const CORE_WRITES: readonly ChatWrite[] = [
  // ------------------------------------------------------------------- contacts
  {
    name: "log_note",
    title: "Log a note",
    description:
      "Propose logging a dated note on a contact's timeline — something that happened or was " +
      "said. The user confirms it before it is written.",
    inputSchema: {
      contactId: uuid,
      text: z.string().min(1).max(2000),
      occurred_on: isoDay.optional().describe("The day it happened (YYYY-MM-DD) when the user said it was not today: “last Friday”, “on the 12th”. Never a day still to come."),
    },
    tier: "auto",
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview: (i, sc) =>
      `Log a note on ${name(sc.contacts, i.contactId, "this contact")}${i.occurred_on ? `, ${shortDayLabel(s(i.occurred_on).slice(0, 10))}` : ""}: “${text(i.text, 500)}”`,
    async commit(userId, i, ref) {
      const contactId = s(i.contactId);
      const day = s(i.occurred_on).slice(0, 10);
      const today = ymdInZone(new Date(), await viewerTimeZone(userId));
      if (day > today) throw new UserFacingError("That day hasn’t come yet — a note is for something that happened");
      const { row } = await logNoteInteractionForUser(
        userId,
        {
          contactId,
          rawNotes: text(i.text, 2000),
          source: "chat_proposed",
          externalId: `chat:${ref.messageId}:${ref.actionId}`,
          interactionDate: day && day < today ? day : undefined,
        },
        { skipRevalidate: true }
      );
      return { resultId: row.id, href: `/contacts/${contactId}`, undo: { tool: "delete_interaction", input: { interactionId: row.id } } };
    },
  },
  {
    name: "update_contact",
    title: "Update a contact",
    description:
      "Propose changing what Orbit records about a contact: title, company, location, how you " +
      "met, email, phone, LinkedIn, or a dated line appended to their notes. Only the fields " +
      "the user said changed. The user confirms it first.",
    inputSchema: {
      contactId: uuid,
      title: z.string().max(200).optional(),
      company: z.string().max(200).optional(),
      location: z.string().max(200).optional(),
      how_met: z.string().max(500).optional(),
      email: z.string().email().max(320).optional(),
      phone: z.string().max(40).optional(),
      linkedin_url: z.string().url().max(500).optional(),
      notes_append: z.string().max(2000).optional().describe("Added to the end of their notes, dated. Never replaces them."),
    },
    tier: "confirm",
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview(i, sc) {
      const changes = (Object.keys(CONTACT_FIELDS) as Array<keyof typeof CONTACT_FIELDS>)
        .filter((k) => typeof i[k] === "string" && i[k])
        .map((k) => `${FIELD_LABEL[k]} → “${text(i[k], 200)}”`);
      if (typeof i.notes_append === "string" && i.notes_append) changes.push(`add to notes: “${text(i.notes_append, 200)}”`);
      return `Update ${name(sc.contacts, i.contactId, "this contact")}: ${changes.join(", ") || "nothing"}`;
    },
    async commit(userId, i) {
      const contactId = s(i.contactId);
      const before = await ownedContact(userId, contactId);
      if (!before) throw new UserFacingError("That contact is gone — it may have been deleted");
      const patch: Record<string, string> = {};
      const previous: Record<string, string | null> = {};
      let notesAdded: string | undefined;
      for (const [key, column] of Object.entries(CONTACT_FIELDS)) {
        if (typeof i[key] !== "string" || !i[key]) continue;
        patch[column] = text(i[key], key === "how_met" ? 500 : 500);
        previous[column] = (before as Record<string, unknown>)[column] as string | null;
      }
      if (typeof i.notes_append === "string" && i.notes_append) {
        const day = new Date().toISOString().slice(0, 10);
        notesAdded = `[${day}] ${text(i.notes_append, 2000)}`;
        patch.notes = before.notes?.trim() ? `${before.notes.trimEnd()}\n\n${notesAdded}` : notesAdded;
      }
      if (!Object.keys(patch).length) throw new UserFacingError("Nothing to change");
      // Confirmed by the person before it runs: theirs.
      await updateContactForUser(userId, contactId, patch, { skipRevalidate: true, by: "user" });
      return { resultId: contactId, href: `/contacts/${contactId}`, undo: { tool: "restore_contact_fields", input: { contactId, fields: previous, ...(notesAdded ? { notesAdded } : {}) } } };
    },
  },
  {
    name: "add_tags",
    title: "Tag a contact",
    description: "Propose adding tags to a contact (existing tags stay). The user confirms it first.",
    inputSchema: { contactId: uuid, tags: z.array(z.string().min(1).max(40)).min(1).max(5) },
    tier: "auto",
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview: (i, sc) =>
      `Tag ${name(sc.contacts, i.contactId, "this contact")} ${(Array.isArray(i.tags) ? i.tags : []).map((t) => `“${text(t, 40)}”`).join(", ")}`,
    async commit(userId, i) {
      const contactId = s(i.contactId);
      const before = await ownedContact(userId, contactId);
      if (!before) throw new UserFacingError("That contact is gone — it may have been deleted");
      const current = before.contactTags.map((ct) => ct.tag.name);
      const added = (Array.isArray(i.tags) ? i.tags : []).map((t) => text(t, 40)).filter(Boolean);
      const next = [...new Set([...current, ...added])];
      await updateContactForUser(userId, contactId, { tagNames: next }, { skipRevalidate: true });
      // Only the tags this change put on: one the contact already had stays through an undo.
      const had = new Set(current.map((t) => t.toLowerCase()));
      const fresh = added.filter((t) => !had.has(t.toLowerCase()));
      return { resultId: contactId, href: `/contacts/${contactId}`, undo: { tool: "restore_tags", input: { contactId, added: fresh } } };
    },
  },
  {
    name: "remove_tags",
    title: "Remove tags from a contact",
    description: "Propose removing tags from a contact. The user confirms it first.",
    inputSchema: { contactId: uuid, tags: z.array(z.string().min(1).max(40)).min(1).max(5) },
    tier: "confirm",
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview: (i, sc) =>
      `Remove ${(Array.isArray(i.tags) ? i.tags : []).map((t) => `“${text(t, 40)}”`).join(", ")} from ${name(sc.contacts, i.contactId, "this contact")}`,
    async commit(userId, i) {
      const contactId = s(i.contactId);
      const before = await ownedContact(userId, contactId);
      if (!before) throw new UserFacingError("That contact is gone — it may have been deleted");
      const current = before.contactTags.map((ct) => ct.tag.name);
      const drop = new Set((Array.isArray(i.tags) ? i.tags : []).map((t) => text(t, 40).toLowerCase()));
      await updateContactForUser(userId, contactId, { tagNames: current.filter((t) => !drop.has(t.toLowerCase())) }, { skipRevalidate: true });
      const removed = current.filter((t) => drop.has(t.toLowerCase()));
      return { resultId: contactId, href: `/contacts/${contactId}`, undo: { tool: "restore_tags", input: { contactId, removed } } };
    },
  },
  {
    name: "create_contact",
    title: "Add a contact",
    description:
      "Propose adding someone the user says they met to their contacts — never a person from " +
      "the lists. A confident duplicate is refused when the user confirms.",
    inputSchema: {
      full_name: z.string().min(1).max(200),
      title: z.string().max(200).optional(),
      company: z.string().max(200).optional(),
      email: z.string().email().max(320).optional(),
      how_met: z.string().max(500).optional(),
    },
    tier: "confirm",
    refs: () => ({}),
    preview(i) {
      const role = [text(i.title, 200), text(i.company, 200)].filter(Boolean).join(" @ ");
      return `Add ${text(i.full_name, 200)}${role ? ` (${role})` : ""} to your contacts`;
    },
    async commit(userId, i) {
      const fields = {
        fullName: text(i.full_name, 200),
        ...(i.title ? { title: text(i.title, 200) } : {}),
        ...(i.company ? { company: text(i.company, 200) } : {}),
        ...(i.email ? { email: s(i.email).trim() } : {}),
        ...(i.how_met ? { howMet: text(i.how_met, 500) } : {}),
      };
      const best = await findConfidentDuplicate(userId, fields);
      if (best && best.confidence >= DUPLICATE_MERGE_CONFIDENCE) {
        throw new UserFacingError(`“${best.contact.fullName}” is already in your contacts`);
      }
      const created = await createContactForUser(userId, { ...fields, source: "chat_proposed" }, { skipRevalidate: true });
      return { resultId: created.id, href: `/contacts/${created.id}`, undo: { tool: "delete_created_contact", input: { contactId: created.id } } };
    },
  },
  {
    name: "delete_contact",
    title: "Delete a contact",
    description:
      "Propose deleting a contact and everything Orbit holds on them. Only when the user asks " +
      "for exactly that. Cannot be undone.",
    inputSchema: { contactId: uuid },
    tier: "confirm",
    destructive: true,
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview: (i, sc) =>
      `Delete ${name(sc.contacts, i.contactId, "this contact")} and their notes, reminders and history. This cannot be undone.`,
    async commit(userId, i) {
      const { deleted } = await deleteContactForUser(userId, s(i.contactId));
      if (!deleted) throw new UserFacingError("That contact is gone — it may have been deleted");
      return { resultId: null, href: "/contacts", undo: null };
    },
  },
  {
    name: "complete_action_item",
    title: "Tick off a commitment",
    description: "Propose marking an open action item from the user's notes as done, by its item_id.",
    inputSchema: { actionItemId: uuid },
    tier: "auto",
    refs: (i) => ({ actionItems: [s(i.actionItemId)] }),
    preview: (i, sc) => `Mark “${name(sc.actionItems, i.actionItemId, "this commitment")}” done`,
    async commit(userId, i) {
      const row = await setActionItemStatusForUser(userId, s(i.actionItemId), "done");
      if (!row) throw new UserFacingError("That item is gone — it may have been deleted");
      return { resultId: s(i.actionItemId), href: null, undo: { tool: "reopen_action_item", input: { actionItemId: s(i.actionItemId) } } };
    },
  },

  // ------------------------------------------------------------------ reminders
  {
    name: "create_reminder",
    title: "Set a reminder",
    description:
      "Propose a reminder, optionally about a contact and with a due date: YYYY-MM-DD, or " +
      "YYYY-MM-DDTHH:mm in the user's own time when they named a time.",
    inputSchema: {
      title: z.string().min(1).max(200),
      contactId: uuid.optional(),
      description: z.string().max(2000).optional(),
      // Refused here, "tonight" goes back to the model to fix; at the tap it would only fail.
      due_date: z.string().max(40).regex(/^(?:$|\d{4}-\d{2}-\d{2})/, "Use YYYY-MM-DD or YYYY-MM-DDTHH:mm.").optional().describe("YYYY-MM-DD, or YYYY-MM-DDTHH:mm in the user's time zone; within a year."),
      asked_for: askedFor,
    },
    tier: "auto",
    refs: (i) => ({ contacts: i.contactId ? [s(i.contactId)] : [] }),
    contactOf: (i) => (i.contactId ? s(i.contactId) : null),
    normalize: (i, { timeZone }) => (i.due_date ? { ...i, due_date: atInstant(i.due_date, timeZone) } : i),
    preview(i, sc) {
      const at = wallLabel(i.due_date);
      const due = at ? null : dueDayOf(s(i.due_date), "UTC");
      const who = i.contactId ? ` — ${name(sc.contacts, i.contactId, "this contact")}` : "";
      return `Remind you: ${text(i.title, 200)}${who}${at ? `, ${at}` : due ? ` by ${due}` : ""}`;
    },
    async commit(userId, i) {
      const row = await createReminderForUser(userId, {
        title: text(i.title, 200),
        contactId: i.contactId ? s(i.contactId) : undefined,
        description: i.description ? text(i.description, 2000) : undefined,
        dueDate: i.due_date ? await dueWithinYear(userId, i.due_date) : undefined,
        reminderType: "manual",
        // A chat card the person accepted, which `followup_set` counts as a suggestion.
      }, { origin: "suggestion" });
      if (!row) throw new UserFacingError("Couldn’t set that reminder");
      const href = await remindersHref(userId, row.dueDate?.toISOString() ?? null);
      return { resultId: row.id, href, undo: { tool: "dismiss_created_reminder", input: { reminderId: row.id } } };
    },
  },
  {
    // A `meet` reminder at the meeting's time, so it shows in Reminders and on the dashboard's
    // Today's meetings — and, when the person let Orbit add events (`@/lib/calendar-write`),
    // an event on their own calendar too, linked by the reminder's `calendar_event_key`.
    // Nobody is invited and nothing is sent.
    name: "create_meeting",
    title: "Add a meeting",
    description:
      "Propose a meeting, call or coffee at a set time, optionally with a contact: a title, " +
      "starts_at as YYYY-MM-DDTHH:mm in the user's own time, and where. Nobody is invited.",
    inputSchema: {
      title: z.string().min(1).max(200),
      contactId: uuid.optional(),
      starts_at: z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/, "Use YYYY-MM-DDTHH:mm."),
      duration_min: z.number().int().min(5).max(480).optional(),
      location: z.string().max(200).optional(),
      asked_for: askedFor,
    },
    tier: "auto",
    refs: (i) => ({ contacts: i.contactId ? [s(i.contactId)] : [] }),
    contactOf: (i) => (i.contactId ? s(i.contactId) : null),
    normalize: (i, { timeZone }) => ({ ...i, starts_at: atInstant(i.starts_at, timeZone) }),
    preview(i, sc) {
      const who = i.contactId ? ` with ${name(sc.contacts, i.contactId, "this contact")}` : "";
      const at = wallLabel(i.starts_at) ?? s(i.starts_at).slice(0, 10);
      const where = i.location ? ` at ${text(i.location, 200)}` : "";
      return `Add “${text(i.title, 200)}”${who}, ${at}${where}`;
    },
    async commit(userId, i) {
      const startsAt = await dueWithinYear(userId, i.starts_at, "That time is outside the next year");
      const details = [
        i.location ? `Where: ${text(i.location, 200)}` : null,
        i.duration_min ? `${Number(i.duration_min)} min` : null,
      ].filter(Boolean).join(" · ");
      const row = await createReminderForUser(userId, {
        title: text(i.title, 200),
        contactId: i.contactId ? s(i.contactId) : undefined,
        description: details || undefined,
        dueDate: startsAt,
        reminderType: "manual",
        actionKind: "meet",
      }, { origin: "suggestion" });
      if (!row) throw new UserFacingError("Couldn’t add that meeting");
      // The calendar is extra: a refusal or an outage leaves the meeting in Orbit, and the
      // card offers to add it again.
      let onCalendar = false;
      try {
        const added = await addCalendarMeeting(userId, {
          title: row.title,
          startsAt: new Date(startsAt),
          durationMin: i.duration_min ? Number(i.duration_min) : null,
          location: i.location ? text(i.location, 200) : null,
        });
        if (added) {
          const db = await getDb();
          await db.update(reminders).set({ calendarEventKey: added.eventId }).where(and(eq(reminders.id, row.id), eq(reminders.userId, userId)));
          onCalendar = true;
        }
      } catch (err) {
        reportError(err, { where: "chat.create_meeting.calendar", userId, level: "warning" });
      }
      const href = await remindersHref(userId, startsAt);
      return { resultId: row.id, href, undo: { tool: "remove_created_meeting", input: { reminderId: row.id, onCalendar } } };
    },
  },
  {
    name: "complete_reminder",
    title: "Complete a reminder",
    description: "Propose marking one of the user's reminders done, by its reminder_id.",
    inputSchema: { reminderId: uuid },
    tier: "auto",
    refs: (i) => ({ reminders: [s(i.reminderId)] }),
    preview: (i, sc) => `Mark “${name(sc.reminders, i.reminderId, "this reminder")}” done`,
    async commit(userId, i) {
      const snap = await completeReminder(userId, s(i.reminderId));
      if (!snap) throw new UserFacingError("That reminder is gone — it may have been deleted");
      return { resultId: s(i.reminderId), href: "/reminders", undo: { tool: "reopen_reminder", input: { snapshot: snap } } };
    },
  },
  {
    name: "snooze_reminder",
    title: "Snooze a reminder",
    description: "Propose pushing one of the user's reminders back a number of days (1–90).",
    inputSchema: { reminderId: uuid, days: z.number().int().min(1).max(90) },
    tier: "auto",
    refs: (i) => ({ reminders: [s(i.reminderId)] }),
    preview: (i, sc) => `Snooze “${name(sc.reminders, i.reminderId, "this reminder")}” for ${plural(Number(i.days), "day")}`,
    async commit(userId, i) {
      const snap = await snoozeReminder(userId, s(i.reminderId), Number(i.days));
      if (!snap) throw new UserFacingError("That reminder is gone — it may have been deleted");
      return { resultId: s(i.reminderId), href: "/reminders", undo: { tool: "unsnooze_reminder", input: { snapshot: snap } } };
    },
  },
  {
    name: "reschedule_reminder",
    title: "Move a reminder to a date",
    description: "Propose moving one of the user's reminders to a specific day (YYYY-MM-DD, within a year).",
    inputSchema: { reminderId: uuid, due_date: isoDay },
    tier: "auto",
    refs: (i) => ({ reminders: [s(i.reminderId)] }),
    preview: (i, sc) => `Move “${name(sc.reminders, i.reminderId, "this reminder")}” to ${s(i.due_date).slice(0, 10)}`,
    async commit(userId, i) {
      const due = await dueWithinYear(userId, `${s(i.due_date).slice(0, 10)}T12:00:00Z`);
      const snap = await snoozeReminderTo(userId, s(i.reminderId), new Date(due));
      if (!snap) throw new UserFacingError("That reminder is gone — it may have been deleted");
      return { resultId: s(i.reminderId), href: "/reminders", undo: { tool: "unsnooze_reminder", input: { snapshot: snap } } };
    },
  },
  {
    name: "delete_reminder",
    title: "Delete a reminder",
    description: "Propose deleting one of the user's reminders, by its reminder_id. Only when asked.",
    inputSchema: { reminderId: uuid },
    tier: "confirm",
    refs: (i) => ({ reminders: [s(i.reminderId)] }),
    preview: (i, sc) => `Delete the reminder “${name(sc.reminders, i.reminderId, "this reminder")}”`,
    async commit(userId, i) {
      const snap = await dismissReminder(userId, s(i.reminderId));
      if (!snap) throw new UserFacingError("That reminder is gone — it may have been deleted");
      return { resultId: null, href: "/reminders", undo: { tool: "restore_reminder", input: { snapshot: snap } } };
    },
  },
  {
    name: "schedule_follow_up",
    title: "Schedule a follow-up",
    description: "Propose a follow-up with a contact in a number of days (1–90).",
    inputSchema: { contactId: uuid, days: z.number().int().min(1).max(90) },
    tier: "confirm",
    refs: (i) => ({ contacts: [s(i.contactId)] }),
    contactOf: (i) => s(i.contactId),
    preview: (i, sc) => `Schedule a follow-up with ${name(sc.contacts, i.contactId, "this contact")} in ${plural(Number(i.days), "day")}`,
    async commit(userId, i) {
      const result = await scheduleContactFollowUpForUser(userId, s(i.contactId), Number(i.days), { origin: "suggestion" });
      return { resultId: result.reminder?.id ?? null, href: "/reminders", undo: null };
    },
  },

  // --------------------------------------------------------------------- events
  {
    name: "create_event",
    title: "Add an event",
    description:
      "Propose adding an event the user is going to or went to: title, day, venue and city. " +
      "No link — Orbit does not fetch pages a chat names.",
    inputSchema: {
      title: z.string().min(1).max(200),
      starts_on: isoDay.optional(),
      venue: z.string().max(200).optional(),
      city: z.string().max(120).optional(),
    },
    tier: "confirm",
    refs: () => ({}),
    preview(i) {
      const where = [text(i.venue, 200), text(i.city, 120)].filter(Boolean).join(", ");
      return `Add the event “${text(i.title, 200)}”${i.starts_on ? ` on ${s(i.starts_on).slice(0, 10)}` : ""}${where ? ` at ${where}` : ""}`;
    },
    async commit(userId, i) {
      // As the add dialog stores a day: UTC midnight and no zone, which the event pages read as a date alone.
      const startsAt = i.starts_on ? new Date(`${s(i.starts_on).slice(0, 10)}T00:00:00Z`) : null;
      const row = await createEventForUser(userId, {
        title: text(i.title, 200),
        startsAt: startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt : null,
        venue: i.venue ? text(i.venue, 200) : null,
        city: i.city ? text(i.city, 120) : null,
      });
      return { resultId: row.id, href: `/events/${row.id}`, undo: { tool: "delete_created_event", input: { eventId: row.id } } };
    },
  },
  {
    name: "mark_spoke_to",
    title: "Mark who the user spoke to",
    description:
      "Propose marking people on an event's roster as people the user spoke to, by the " +
      "attendeeId values get_event_roster returns.",
    inputSchema: { eventId: uuid, attendeeIds: z.array(uuid).min(1).max(20) },
    tier: "auto",
    refs: (i) => ({ events: [s(i.eventId)], attendees: (Array.isArray(i.attendeeIds) ? i.attendeeIds : []).map(s) }),
    preview(i, sc) {
      const ids = (Array.isArray(i.attendeeIds) ? i.attendeeIds : []).map(s);
      const names = ids.map((id) => sc.attendees.get(id) ?? "someone").slice(0, 4);
      const more = ids.length > names.length ? ` and ${ids.length - names.length} more` : "";
      return `Mark that you spoke to ${names.join(", ")}${more} at ${name(sc.events, i.eventId, "this event")}`;
    },
    async commit(userId, i) {
      const eventId = s(i.eventId);
      const attendeeIds = (Array.isArray(i.attendeeIds) ? i.attendeeIds : []).map(s);
      // The write below is scoped to the user's own rows already; this makes another account's
      // event (or a deleted one) a refusal rather than a "done" that changed nothing.
      if (!(await getEventForUser(userId, eventId))) throw new UserFacingError("That event is gone — it may have been deleted");
      await setSpokeToForUser(userId, eventId, attendeeIds, true);
      return { resultId: eventId, href: `/events/${eventId}`, undo: { tool: "unmark_spoke_to", input: { eventId, attendeeIds } } };
    },
  },
  {
    name: "delete_event",
    title: "Delete an event",
    description: "Propose deleting one of the user's events and its roster. Only when asked. Cannot be undone.",
    inputSchema: { eventId: uuid },
    tier: "confirm",
    destructive: true,
    refs: (i) => ({ events: [s(i.eventId)] }),
    preview: (i, sc) => `Delete the event “${name(sc.events, i.eventId, "this event")}” and its roster. This cannot be undone.`,
    async commit(userId, i) {
      await deleteEventForUser(userId, s(i.eventId));
      return { resultId: null, href: "/events", undo: null };
    },
  },
];

/** Every change chat can make: the core catalog above and the feature writes. */
export const CHAT_WRITES: readonly ChatWrite[] = [...CORE_WRITES, ...FEATURE_WRITES];

/* ------------------------------------------------------------------------ undo ----- */

const CORE_UNDO = {
  async delete_interaction(userId: string, input: Record<string, unknown>) {
    await deleteInteractionForUser(userId, s(input.interactionId), { skipRevalidate: true });
  },
  /**
   * Notes lose only the paragraph this change added, so what was written since stays. It used to
   * put back the notes from before the change; cards saved then still carry them in `fields`.
   */
  async restore_contact_fields(userId: string, input: Record<string, unknown>) {
    const contactId = s(input.contactId);
    const fields = (input.fields ?? {}) as Record<string, string | null>;
    // A field that was empty before goes back to empty, not to the proposed value.
    const patch = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v ?? ""]));
    if (typeof input.notesAdded === "string" && input.notesAdded) {
      const now = await ownedContact(userId, contactId);
      if (!now) throw new UserFacingError("That contact is gone — it may have been deleted");
      // Padded so only a whole paragraph matches. One edited since is theirs now, and left alone.
      const notes = `\n\n${now.notes ?? ""}\n\n`;
      const at = notes.lastIndexOf(`\n\n${input.notesAdded}\n\n`);
      if (at >= 0) patch.notes = `${notes.slice(0, at)}${notes.slice(at + input.notesAdded.length + 2)}`.trim();
    }
    if (Object.keys(patch).length) await updateContactForUser(userId, contactId, patch, { skipRevalidate: true });
  },
  /**
   * Reverses only the tags one change `added` or `removed`, against the tags as they stand now.
   * It used to put back the whole list from before the change, which dropped a tag added since
   * and revived one undone since. Cards saved before that was fixed still carry that list
   * (`tags`), the only record they have, so it is honoured for them.
   */
  async restore_tags(userId: string, input: Record<string, unknown>) {
    const contactId = s(input.contactId);
    const list = (v: unknown) => (Array.isArray(v) ? v.map(s) : []);
    let tagNames = list(input.tags);
    if (!Array.isArray(input.tags)) {
      const now = await ownedContact(userId, contactId);
      if (!now) throw new UserFacingError("That contact is gone — it may have been deleted");
      const added = new Set(list(input.added).map((t) => t.toLowerCase()));
      tagNames = [...now.contactTags.map((ct) => ct.tag.name).filter((t) => !added.has(t.toLowerCase())), ...list(input.removed)];
    }
    await updateContactForUser(userId, contactId, { tagNames }, { skipRevalidate: true });
  },
  async delete_created_contact(userId: string, input: Record<string, unknown>) {
    await deleteContactForUser(userId, s(input.contactId));
  },
  async reopen_action_item(userId: string, input: Record<string, unknown>) {
    await setActionItemStatusForUser(userId, s(input.actionItemId), "open");
  },
  async dismiss_created_reminder(userId: string, input: Record<string, unknown>) {
    await dismissReminder(userId, s(input.reminderId));
  },
  async remove_created_meeting(userId: string, input: Record<string, unknown>) {
    // The calendar event first: a reminder dismissed with its event still on the calendar
    // would leave nothing in Orbit to undo it from.
    const db = await getDb();
    const row = await db.query.reminders.findFirst({
      where: and(eq(reminders.id, s(input.reminderId)), eq(reminders.userId, userId)),
      columns: { calendarEventKey: true },
    });
    if (row?.calendarEventKey) await removeCalendarMeeting(userId, row.calendarEventKey);
    await dismissReminder(userId, s(input.reminderId));
  },
  async reopen_reminder(userId: string, input: Record<string, unknown>) {
    const { restored } = await reopenReminder(userId, input.snapshot as CompletionSnapshot);
    if (!restored) throw new UserFacingError("That reminder has changed since — open it to undo by hand");
  },
  async unsnooze_reminder(userId: string, input: Record<string, unknown>) {
    const { restored } = await unsnoozeReminder(userId, input.snapshot as SnoozeSnapshot);
    if (!restored) throw new UserFacingError("That reminder has changed since — open it to undo by hand");
  },
  async restore_reminder(userId: string, input: Record<string, unknown>) {
    const { restored } = await restoreDismissedReminder(userId, input.snapshot as DismissSnapshot);
    if (!restored) throw new UserFacingError("That reminder has changed since — open it to undo by hand");
  },
  async delete_created_event(userId: string, input: Record<string, unknown>) {
    await deleteEventForUser(userId, s(input.eventId));
  },
  async unmark_spoke_to(userId: string, input: Record<string, unknown>) {
    await setSpokeToForUser(userId, s(input.eventId), (Array.isArray(input.attendeeIds) ? input.attendeeIds : []).map(s), false);
  },
} as const;

const UNDO: Record<string, UndoFn> = { ...CORE_UNDO, ...FEATURE_UNDO };

export type UndoName = keyof typeof UNDO;

export function chatWriteNamed(toolName: string): ChatWrite | undefined {
  return CHAT_WRITES.find((w) => w.name === toolName);
}

/** Validate stored input against the write's own schema again — a row is data, not trusted. */
export function parseWriteInput(write: ChatWrite, input: unknown): Record<string, unknown> | null {
  const parsed = z.object(write.inputSchema).safeParse(input);
  return parsed.success ? (parsed.data) : null;
}

export async function runUndo(userId: string, step: UndoStep): Promise<void> {
  const fn = UNDO[step.tool];
  if (!fn) throw new UserFacingError("That can’t be undone from here");
  await fn(userId, step.input ?? {});
}

/** True when the input touches a field Orbit uses to tell people apart. */
export function touchesIdentity(write: ChatWrite, input: Record<string, unknown>): boolean {
  return write.name === "update_contact" && [...IDENTITY_FIELDS].some((k) => typeof input[k] === "string" && input[k]);
}

/* ------------------------------------------------------------ the MCP face ----- */

/** How one catalog write is offered over MCP. */
type McpWriteFace = {
  /** What an outside agent reads: it says where each id comes from, since there is no proposal scope. */
  description: string;
  /** The page this write belongs to; MCP lists the tool only once that page is released. */
  releasedSurface?: string;
  /** A narrower schema than chat's, where chat's would let an agent do something MCP never does. */
  inputSchema?: OrbitTool["inputSchema"];
};

/**
 * The catalog writes an outside agent may make over MCP that it could not before (`docs/mcp-vision.md`:
 * read broadly, write carefully, never delete), with the descriptions an agent reads. They run
 * the catalog's own commit — same validation, same ownership, entitlement and page checks —
 * directly, as MCP writes always have; nothing here proposes. Each one's ids come from an MCP
 * read, and each commit refuses an id that is not the caller's on its own, since MCP has no
 * proposal scope.
 *
 * Left out:
 * - every delete and removal: `delete_*`, `remove_tags`, `remove_goal`, `discard_meeting`,
 *   `dismiss_recommendation`, and `set_schools`, which replaces the whole list (MCP never removes
 *   anything — `smoke-mcp-server` holds that line);
 * - `draft_email`, which only opens Orbit's own send dialog, and every outreach write that touches
 *   a message (`update_outreach_draft`, `log_outreach_outcome`): their ids come from
 *   `list_outreach_messages`, which carries message bodies and so stays in chat;
 * - `log_recruiter`, which can add to the recruiter directory other accounts share;
 * - the meeting writes, since no MCP read returns a meeting's id (transcripts stay in chat);
 * - `set_radar_autopilot`: settings always ask a person;
 * - the writes MCP already has under its own tools (`log_interaction`, `update_contact`,
 *   `create_reminder`, `complete_reminder`, `snooze_reminder`, `schedule_follow_up`,
 *   `create_contact`), and `complete_action_item`, since no MCP read returns an action item's id.
 */
const MCP_WRITES: Record<string, McpWriteFace> = {
  add_tags: { description: "Add up to 5 tags to one of the user's contacts, by contactId. A tag the user does not have yet is created." },
  reschedule_reminder: {
    description: "Move one of the user's reminders (reminderId from list_reminders) to a day in the next year, as YYYY-MM-DD.",
  },
  create_event: {
    description:
      "Add an event the user is going to or went to: title, day (YYYY-MM-DD), venue and city. There is no link field: " +
      "Orbit does not fetch pages an agent names.",
  },
  mark_spoke_to: {
    description: "Mark that the user spoke to people at one of their events, by eventId and the attendeeIds get_event_roster returned.",
  },
  add_goal: {
    description: "Add one goal to the user's list of what they are working toward (at most 200 characters). get_goals shows the list.",
  },
  create_opportunity: {
    description:
      "Track an opportunity on one of the user's contacts (contactId from search_contacts): its kind, a short label, " +
      "optionally its direction (they_offer: they can help the user; you_ask: the user is asking them) and a due day (YYYY-MM-DD).",
  },
  update_opportunity: {
    description: "Change an opportunity's kind, label, direction or due day, by its id from list_opportunities.",
  },
  set_opportunity_status: {
    description: "Move an opportunity (id from list_opportunities) to open, in_progress, landed, passed or dismissed.",
  },
  schedule_recommendation: {
    description:
      "Act on one of radar's suggestions (id from list_radar_cards) by scheduling a follow-up reminder with that person " +
      "in 3, 7 or 14 days.",
    releasedSurface: "page.radar",
  },
  snooze_recommendation: {
    description: "Snooze one of radar's suggestions (id from list_radar_cards) for a week (1w) or a month (1m).",
    releasedSurface: "page.radar",
  },
  update_campaign: {
    description:
      "Change an outreach campaign's name, message intent, reply call to action or tone (id from list_campaigns). " +
      "Never its audience, status or schedule, and nothing is sent.",
    releasedSurface: "page.outreach",
  },
  update_recruiter_link: {
    description:
      "Change the user's own status (planned, contacted, active), rating (1–5) or notes for a recruiter they have logged " +
      "(recruiterId from list_my_recruiters).",
    releasedSurface: "page.recruiters",
    // Chat may archive one; MCP never archives.
    inputSchema: {
      recruiterId: z.string().uuid(),
      status: z.enum(["planned", "contacted", "active"]).optional(),
      personal_rating: z.number().int().min(1).max(5).optional(),
      notes: z.string().max(2000).optional(),
    },
  },
};

export const MCP_CHAT_WRITE_TOOLS: readonly OrbitTool[] = CHAT_WRITES.filter((w) => w.name in MCP_WRITES).map((write): OrbitTool => {
  const face = MCP_WRITES[write.name];
  return {
    name: write.name,
    title: write.title,
    description: face.description,
    inputSchema: face.inputSchema ?? write.inputSchema,
    surfaces: ["mcp"],
    scope: "write",
    resultLabel: null,
    ...(face.releasedSurface ? { releasedSurface: face.releasedSurface } : {}),
    async run(userId, args: Record<string, unknown>) {
      try {
        const out = await write.commit(userId, args, { messageId: "mcp", actionId: randomUUID() });
        return { done: true, ...(out.resultId ? { id: out.resultId } : {}) };
      } catch (err) {
        if (err instanceof UserFacingError) return toolError(err.message);
        throw err;
      }
    },
  };
});
