/**
 * The input boundary of the capture Server Actions in `src/actions/capture.ts`: reading
 * media, parsing notes, and saving the reviewed result (`confirmBulkCapture`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before an action does anything: the
 * right keys (`strictObject`, so a key the app never sends is refused rather than carried
 * along, the audit H-01 lesson), the right types, bounded strings and lists, and the closed
 * sets taken from their own types.
 *
 * `confirmBulkCapture` is where that matters most. `NoteBatchParticipantInput` is also the
 * shape the server's own unattended paths use, and it carries options no person should set:
 * `fillOnly`, `externalIdBase` and `interactionSource` (a Drive or Granola import's identity),
 * `opportunities` ("already validated — this module stores, it does not re-decide"),
 * `cadenceDays`/`cadencePhrase`, `webResearchKey` and a per-person `sourceHash`. The review UI
 * sends none of them; here they are refused.
 *
 * Value rules stay where they were and still run after this: the upload-size message, the
 * recomputed note hash, the meeting-session ownership check, the mention-pick sanitiser.
 */
import { z } from "zod";
import type { ReminderActionKind, ReminderCategory, ReminderOrigin, ReminderPriority } from "@/db/schema";
import { noteParseSchema } from "@/lib/ai";
import { CAPTURE_MAX_UPLOAD_BYTES } from "@/lib/capture-limits";
import type { MentionMatchedBy } from "@/lib/mention-resolution";
import { REMINDER_ACTION_KINDS } from "@/lib/reminder-action-kind";
import type { DateBasis } from "@/lib/relative-date";

/**
 * Note text. Captures have no stored cap; this is above anything that fits in a request
 * (Vercel refuses bodies over 4.5 MB before an action runs), so only a crafted call meets it.
 */
const CAPTURE_TEXT_CEILING = 5_000_000;
/** Base64 for one file: past the action's own total-upload check, so that check keeps its message. */
const MEDIA_BASE64_CEILING = Math.ceil((CAPTURE_MAX_UPLOAD_BYTES * 4) / 3) * 2;
/** One parsed person, as JSON. A real one is a few kilobytes even with every enrichment field. */
const PARSED_PERSON_JSON_CEILING = 200_000;

const text = (max: number) => z.string().max(max);
const id = text(64);
const shortText = text(1_000);
const longText = text(CAPTURE_TEXT_CEILING);
/** An ISO day or instant as the server minted it; the save path reads the value. */
const isoText = text(64);

/** A closed set from an exhaustive record, so a value added to the type must be added here. */
function exhaustive<T extends string>(values: Record<T, true>) {
  return z.enum(Object.keys(values) as [T, ...T[]]);
}

// ── ingestCaptureMedia ─────────────────────────────────────────────────────────────────

const captureMediaFileSchema = z.strictObject({
  filename: text(1_000),
  mimeType: text(255),
  base64: text(MEDIA_BASE64_CEILING),
});

export const ingestCaptureMediaInputSchema = z.strictObject({
  text: longText.optional(),
  // The scan cap is 12 pages and audio 3; the media reader refuses past those, by name.
  files: z.array(captureMediaFileSchema).max(100).optional(),
});

// ── parseBulkCaptureNotes ──────────────────────────────────────────────────────────────

const optionalText = shortText.nullish();

/**
 * Every key of `CaptureParseHints`. Hints come back from `ingestCaptureMedia` and are sent
 * on as they are; the parse overwrites `today`, `goals` and `self` from the server's own
 * values, so accepting them costs nothing and refusing them would break a round trip.
 */
export const captureParseHintsInputSchema = z
  .strictObject({
    eventDate: optionalText,
    today: optionalText,
    seedPeople: z
      .array(
        z.strictObject({
          name: optionalText,
          email: optionalText,
          linkedinUrl: optionalText,
          title: optionalText,
          company: optionalText,
        }),
      )
      .max(500)
      .optional(),
    interactionType: optionalText,
    metAt: optionalText,
    goals: z.array(shortText).max(100).optional(),
    self: z.strictObject({ name: optionalText, email: optionalText }).nullish(),
  })
  .nullish();

export const bulkParseOptionsInputSchema = z
  .strictObject({
    meetingSessionId: id.nullish(),
    // Re-sanitised by the action (`sanitizeMentionPicks`); this only bounds the list.
    mentionPicks: z.array(z.strictObject({ id: id, name: shortText })).max(500).nullish(),
  })
  .optional();

export const parseBulkCaptureNotesInputSchema = z.strictObject({
  notes: longText,
  hints: captureParseHintsInputSchema,
  opts: bulkParseOptionsInputSchema,
});

// ── confirmBulkCapture ─────────────────────────────────────────────────────────────────

/**
 * The parse result the review echoes back for one person. Checked against the parse's own
 * schema (so it is the shape the parse produces, edits included) and bounded in size, but
 * passed on as sent: the save path reads it exactly as it always has.
 */
const parsedPersonSchema = z
  .record(z.string().max(64), z.unknown())
  .refine((v) => JSON.stringify(v).length <= PARSED_PERSON_JSON_CEILING, { message: "Too large" })
  .refine((v) => noteParseSchema.safeParse(v).success, { message: "Not a parsed note" });

/** What the review UI sends per accepted person (`bulk-notes-panel`, `log-interaction-sheet`). */
const participantSchema = z.strictObject({
  notes: longText,
  parsed: parsedPersonSchema,
  mergeContactId: id.nullish(),
  createReminder: z.boolean(),
  relationshipScore: z.number(),
  closenessChosen: z.boolean().optional(),
  tagNames: z.array(shortText).max(200),
  followUpDays: z.number().nullish(),
  interactionDate: isoText.nullish(),
  interactionType: text(64).nullish(),
});

const DATE_BASES: Record<DateBasis, true> = { absolute: true, relative: true, vague: true };
const ORIGINS: Record<ReminderOrigin, true> = { explicit: true, implied: true };
const PRIORITIES: Record<ReminderPriority, true> = { critical: true, high: true, normal: true, low: true };
const CATEGORIES: Record<ReminderCategory, true> = {
  action_item: true,
  next_step: true,
  waiting_on: true,
  cadence_followup: true,
};
const MATCHED_BY: Record<MentionMatchedBy, true> = {
  exact_name: true,
  name_company: true,
  first_name_unique: true,
  user_pick: true,
  decision: true,
};

const commitmentSchema = z.strictObject({
  title: shortText,
  description: text(10_000).nullable(),
  rawDatePhrase: shortText.nullable(),
  dueDateIso: isoText,
  yearInferred: z.boolean(),
  personName: shortText.nullable(),
  actionKind: z.enum(REMINDER_ACTION_KINDS as [ReminderActionKind, ...ReminderActionKind[]]),
  confidenceScore: z.number(),
  sourceExcerpt: text(10_000),
  dateBasis: exhaustive(DATE_BASES),
  anchorIso: isoText,
  contactId: id.nullish(),
  origin: exhaustive(ORIGINS).optional(),
  priority: exhaustive(PRIORITIES).optional(),
  category: exhaustive(CATEGORIES).optional(),
  timingRationale: shortText.nullish(),
  importanceReason: shortText.nullish(),
});

const mentionSchema = z.strictObject({
  text: shortText,
  context: text(10_000).nullable(),
  nearPerson: shortText.nullable(),
  contactId: id.nullable(),
  confidence: z.number(),
  matchedBy: exhaustive(MATCHED_BY).nullable(),
});

const meetingExtraReminderSchema = z.strictObject({
  kind: z.enum(["action", "blocker", "question"]),
  title: shortText,
  ownerName: shortText.nullable(),
  sourceExcerpt: text(10_000).nullable(),
});

const confirmBatchSchema = z.strictObject({
  sourceHash: text(128),
  sourceText: longText,
  anchorIso: isoText,
  anchorBasis: z.enum(["note", "hint", "upload"]),
  entryPoint: z.enum(["capture", "profile"]).optional(),
  seedContactId: id.nullish(),
  commitments: z.array(commitmentSchema).max(500),
  mentions: z.array(mentionSchema).max(500).optional(),
  skipped: z.strictObject({
    relative: z.number(),
    unverifiable: z.number(),
    past: z.number(),
    relativePhrases: z.array(shortText).max(100).optional(),
  }),
  photoIds: z.array(id).max(100).optional(),
  sources: z.array(text(64)).max(100).optional(),
  // The save keeps the first 40 extra reminders; the list is bounded past that.
  meeting: z
    .strictObject({ sessionId: id, extraReminders: z.array(meetingExtraReminderSchema).max(500) })
    .nullish(),
  again: z.boolean().optional(),
});

export const confirmBulkCaptureInputSchema = z.strictObject({
  items: z.array(participantSchema).max(500),
  batch: confirmBatchSchema,
});
