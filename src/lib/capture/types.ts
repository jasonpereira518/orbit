/**
 * Client-safe shapes for a parsed capture. No runtime imports: the review UI is a client
 * component and anything reachable from `@/db` would drag `node:fs` into its bundle.
 */
import type { CaptureParseHints, ParsedNote, SharedNoteContext } from "@/lib/ai";
import type { RejectedCounts } from "@/lib/date-commitment-extract";
import type { DateBasis } from "@/lib/relative-date";
import type {
  OpportunityDirection,
  OpportunityKind,
  ReminderActionKind,
  ReminderOrigin,
  ReminderPriority,
  ReminderCategory,
} from "@/db/schema";
import type { ImpliedNextStep } from "@/lib/implied-next-steps";
import type { LinkedInLookupSummary } from "@/lib/linkedin-paste";
import type { PreviewMention } from "@/lib/note-batches";

export type BulkNoteDuplicate = {
  id: string;
  fullName: string;
  company: string | null;
  title: string | null;
  reason: string;
  confidence: number;
};

export type BulkNotePersonPreview = {
  key: string;
  notes: string;
  parsed: ParsedNote;
  /** Typed opportunities this person's slice of the note surfaced, already validated. */
  opportunities: CaptureOpportunityPreview[];
  /**
   * Next steps the discussion implied. Offered as reminders and never as action items — an
   * action item is something that was said, and these were not.
   */
  impliedSteps: ImpliedNextStep[];
  /** A rhythm the notes stated for this person ("check in monthly"), resolved to days. */
  cadence: { days: number; phrase: string; sourceExcerpt: string } | null;
  duplicates: BulkNoteDuplicate[];
  suggestedMergeId: string | null;
  /**
   * The decision model is confident this is a NEW person, not any of `duplicates` — so the
   * card should default to "create" rather than to the top name match. Absent otherwise.
   */
  suggestedNew?: boolean;
  /** Shared group/event notes folded into this person's save payload. */
  sharedNoteTexts: string[];
  interactionDate: string | null;
  interactionType: string | null;
  /**
   * Set on a card from a combined upload (`combine-results.ts`): the hash of the note this
   * card came from, which keys its interaction on save, and the file's name for the card.
   * Absent on an ordinary single capture, where the job's own hash is the note's.
   */
  noteHash?: string;
  noteLabel?: string | null;
  /**
   * Set on a card from a note picked in Granola: which note, and when the meeting was. On the
   * card rather than the job because a combined review folds several notes into one new job
   * (`mergeCaptureBatchRows`), and the job's own hints don't survive that. Saving it logs the
   * meeting as Granola's, at its real time, under the id the sync checks.
   */
  granola?: { noteId: string; meetingAt: string };
  /**
   * Set when a web lookup (`capture/web-lookup.ts`) filled empty fields on this card: which
   * ones, the page it read, and the cached brief's key so the save can attach their career.
   */
  web?: { filled: string[]; sourceUrl: string | null; key: string } | null;
};

/** One typed opportunity awaiting review, shaped for the client. */
export type CaptureOpportunityPreview = {
  kind: OpportunityKind;
  label: string;
  direction: OpportunityDirection | null;
  sourceExcerpt: string;
  rawDatePhrase: string | null;
  confidenceScore: number;
  /** YYYY-MM-DD, so a date input round-trips without timezone drift. */
  dueDateIso: string | null;
  /** The model's kind when the referral language test overrode it (see ExtractedOpportunity). */
  overriddenKind?: OpportunityKind;
};

/** A dated commitment awaiting the user's review, shaped for the client. */
export type SuggestedReminderPreview = {
  key: string;
  title: string;
  description: string | null;
  /** Null for an implied step: nobody named a date, so there is no phrase to quote. */
  rawDatePhrase: string | null;
  /** YYYY-MM-DD, so the date input round-trips without timezone drift. */
  dueDateIso: string;
  yearInferred: boolean;
  personName: string | null;
  actionKind: ReminderActionKind;
  confidenceScore: number;
  sourceExcerpt: string;
  dateBasis: DateBasis;
  anchorIso: string;
  /**
   * Whether the notes SAID this, or Orbit inferred it from what was discussed. Drives both
   * the grouping in the review UI and whether `defaultReminderKeys` pre-ticks it.
   */
  origin: ReminderOrigin;
  /** Why Orbit thinks this follows. Only set for implied items, which have no date phrase. */
  rationale: string | null;
  priority?: ReminderPriority;
  category?: ReminderCategory;
  timingRationale?: string | null;
  importanceReason?: string | null;
};

/** A person the note only referred to, with enough detail to offer as a contact later. */
export type MentionedOnlyPerson = {
  name: string;
  context: string | null;
  company: string | null;
};

export type AnchorBasis = "note" | "hint" | "upload";

/** What one parse of a note produces — the `ok` payload of `parseBulkCaptureNotes`. */
export type CaptureParseResult = {
  items: BulkNotePersonPreview[];
  sharedNotes: SharedNoteContext[];
  interactionDate: string | null;
  interactionType: string;
  anchorIso: string;
  anchorBasis: AnchorBasis;
  hints: CaptureParseHints;
  /** The corpus the model read; the hash is its dedupe key. Server-computed, never client-forged. */
  sourceText: string;
  sourceHash: string;
  suggestedReminders: SuggestedReminderPreview[];
  suggestionsSkipped: RejectedCounts;
  mentions: PreviewMention[];
  mentionedOnly: MentionedOnlyPerson[];
  /** Names the model returned as people that read as companies or teams; never carded. */
  skippedNonPeople?: string[];
  /**
   * Set when the notes carried LinkedIn profile URLs, so the review step can say when a
   * name was read off a URL rather than looked up. Null when none were pasted, and absent
   * on a job result stored before this field existed.
   */
  linkedinLookup?: LinkedInLookupSummary | null;
};

// --- the durable capture job ----------------------------------------------------------

/**
 * Where a capture job is in its life. Forward-only except for the reviewing ↔ ready
 * pair (Back on the first card clears the only decision).
 *
 *   ingesting   media is being transcribed inside the upload request
 *   transcribed text is ready; waiting for the person to press Extract
 *   queued      Extract pressed; no runner has claimed it yet
 *   extracting  a runner owns it (`claim_token`), the model is reading
 *   ready       people are extracted, nobody has decided anything
 *   reviewing   at least one card was decided
 *   saving      Save pressed; a runner owns the write
 *   merged      one file of a multi-file upload, folded into a combined job for review
 *               (`combine-results.ts`); kept, not discarded, so its hashes still say
 *               "already captured"
 *   saved | failed | discarded | merged — terminal
 */
export type CaptureJobStatus =
  | "ingesting"
  | "transcribed"
  | "queued"
  | "extracting"
  | "ready"
  | "reviewing"
  | "saving"
  | "saved"
  | "failed"
  | "discarded"
  | "merged";

export const ACTIVE_CAPTURE_JOB_STATUSES: readonly CaptureJobStatus[] = [
  "ingesting",
  "transcribed",
  "queued",
  "extracting",
  "ready",
  "reviewing",
  "saving",
];

/**
 * `"api"` is set ONLY by `src/app/api/v1/notes/route.ts`, never client-forgeable: `noteBody`
 * (`src/lib/api/schemas.ts`) has no `sourceKind` field for a caller to set, the in-app
 * media-upload route's own allow-list (`src/app/api/capture/jobs/route.ts`'s `SOURCE_KINDS`)
 * does not include it either, and `queueCaptureJob` (src/actions/capture-jobs.ts) — a
 * `"use server"` action, reachable by a crafted POST that supplies any literal here —
 * coerces an incoming `"api"` down to `"messy"` before it can reach a new row. That third
 * path is what makes it safe to key a discard exemption on; without the coercion, a forged
 * server-action call could make its own row immortal (the retention purge in
 * `resumeStalledCaptureJobs` never reaps a `ready`/`reviewing` row).
 */
export type CaptureJobSource = "messy" | "voice" | "meeting" | "scan" | "phone" | "api" | "granola";

/** One transcribed block of media, in the order it arrived. */
export type CaptureIngestedBlock = { text: string; source: string };

/**
 * A digest item from a recorded meeting, offered as an extra reminder on the summary.
 * Rebuilt from the stored digest by `meetingExtrasFromDigest` wherever it is needed, so
 * the job row never carries a copy.
 */
export type CaptureMeetingExtra = {
  key: string;
  kind: "action" | "blocker" | "question";
  title: string;
  ownerName: string | null;
  sourceExcerpt: string | null;
  /** Ticked before the person touches anything — your own action items, nothing else. */
  checkedByDefault: boolean;
};

/** What the runner stores once the parse is done. `CaptureParseResult` minus the corpus. */
export type CaptureJobResult = Omit<CaptureParseResult, "sourceText" | "sourceHash"> & {
  saved?: CaptureSavedSummary;
  /**
   * Set on an upload's combined review (`mergeCaptureBatchRows`): the part jobs it folded,
   * in `n0`, `n1`… order. Saving hands each part its own decisions and saves it as its own
   * capture, so every file keeps its own notes and its own history row.
   */
  parts?: string[];
};

export type CaptureDecisionKind = "accept" | "reject" | "skip";

/** The editable fields on a review card, as the person left them. */
export type CapturePersonEdits = {
  name: string | null;
  company: string | null;
  role: string | null;
  metAt: string | null;
  /** Legacy: a decision recorded before takeaways replaced the one summary box. */
  summary: string | null;
  takeaways: string[] | null;
  personalDetails: string[] | null;
  work: {
    team: string | null;
    building: string | null;
    priorities: string[];
    hiring: string | null;
    looking_for: string | null;
  } | null;
  phone: string | null;
  xHandle: string | null;
  website: string | null;
  school: string | null;
  industry: string | null;
  email: string | null;
  linkedinUrl: string | null;
  location: string | null;
};

/**
 * One card's outcome. Follow-up days and "remind me" are deliberately absent: both are
 * derived at save time from closeness and relevance (`src/lib/note-batches.ts`).
 */
export type CaptureDecision = {
  decision: CaptureDecisionKind;
  /** Position in `result.items` — also the person's planet. */
  index: number;
  mergeContactId: string | null;
  relationshipScore: number;
  /** The person moved the closeness control. Absent = the model's suggestion, never written over an existing contact's rating. */
  closenessChosen?: boolean;
  tagNames: string[];
  edits?: Partial<CapturePersonEdits>;
  decidedAt: string;
};

/**
 * A card with no verdict that still holds what the person did to it: one reopened by Back,
 * or edited before Keep was pressed. Pending in every count, never saved — it exists so the
 * card comes back as it was left, on this visit and after a reload.
 */
export type CapturePendingCard = Omit<CaptureDecision, "decision"> & { decision: null };

/** The summary's choices about the dated commitments the parse found. */
export type CaptureReminderChoices = {
  /** Keys of `result.suggestedReminders` that stay ticked. */
  checked: string[];
  overrides: Record<string, { personName?: string | null; dueDateIso?: string; title?: string }>;
};

/**
 * The `decisions` column. Named sections rather than reserved keys, so a person whose
 * key happened to be "meeting" could never collide with the meeting ticks.
 */
export type CaptureDecisions = {
  /** Read through `peopleDecisions` (decided cards only); a `CapturePendingCard` is not a decision. */
  people?: Record<string, CaptureDecision | CapturePendingCard>;
  /** Which meeting digest items become reminders; absent = the defaults. Titles may be edited. */
  meeting?: { extraReminderKeys: string[]; titles?: Record<string, string> };
  reminders?: CaptureReminderChoices;
  /**
   * Which extracted opportunities become rows. Keys are `<personKey>:<index>`.
   *
   * Absent means "the defaults" — keep everything the parse found — so a job whose decisions
   * were written before this section existed does not silently save none of them.
   */
  opportunities?: CaptureOpportunityChoices;
};

export type CaptureOpportunityChoices = {
  checked: string[];
  /** Kind corrections, by the same `<personKey>:<index>` key. */
  kinds?: Record<string, OpportunityKind>;
};

/** One extracted opportunity with the review state the summary keeps for it. */
export type OpportunityReviewItem = CaptureOpportunityPreview & {
  /** `<personKey>:<index>` — the key `CaptureOpportunityChoices` stores. */
  key: string;
  /** Whose card produced it. Shown, never edited: rejecting the person drops the row. */
  personName: string;
  checked: boolean;
};

/** What the save wrote, kept on the job so the saved state can render after a reload. */
export type CaptureSavedSummary = {
  batchId: string;
  created: number;
  updated: number;
  remindersCreated: number;
  /** The ones it wrote, which can be fewer than were planned: a repeat of one already set is skipped. */
  reminders?: { contactId: string | null; title: string; dueIso: string }[];
  contactIds: string[];
  /** contact id by person key, so the saved state can link each card to its profile. */
  contactIdByKey: Record<string, string>;
  /**
   * People undone from the saved page, by person key, and what became of them: a contact this
   * capture added is `removed`, one who was already here is `restored`, and either is `kept`
   * when somebody has changed something about them since.
   */
  takenBack?: Record<string, { outcome: "removed" | "restored" | "kept"; contactId: string }>;
};

export type IgnoredPersonReason = "rejected" | "skipped" | "mentioned";
