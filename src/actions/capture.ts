"use server";

import { requirePageUser } from "@/lib/plan-guards";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireUserId } from "@/lib/auth";
import type { RejectedCounts } from "@/lib/date-commitment-extract";
import { hashSourceNote } from "@/lib/suggested-reminder-utils";
import type { CaptureParseHints } from "@/lib/ai";
import { runCaptureParse } from "@/lib/capture-parse";
import { captureSourceKinds, emptyNoteBatchResult, noteInteractionExternalId } from "@/lib/note-batches";
import { trackCaptureSaved } from "@/lib/capture-events";
import {
  captureImageFiles,
  normalizeCaptureInput,
  type CaptureMediaFile,
} from "@/lib/capture-ingest";
import {
  attachCapturePhotos,
  discardCapturePhotos,
  storeCapturePhotos,
  type StoredCapturePhoto,
} from "@/lib/capture-photos";
import {
  CAPTURE_HISTORY_PAGE,
  listCaptureHistoryFor,
  type CaptureHistoryPage,
} from "@/lib/capture-history";
import { CAPTURE_CLAIM_STALE_MS } from "@/lib/capture-jobs";
import {
  CAPTURE_MAX_UPLOAD_BYTES,
  formatUploadSize,
} from "@/lib/capture-limits";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { interactions } from "@/db/schema";
import { resolveAvatarNow } from "@/lib/avatar-backfill";
import { downloadAndPersistAvatar } from "@/lib/contact-avatar";
import { resolveLinkedInPhotoCached } from "@/lib/shared-avatars";
import { kickEmbeddingBackfill } from "@/lib/embedding-backfill";
import { kickWorkHistoryResearch, linkedInCaptureContactIds } from "@/lib/work-history-research";
import {
  failAbandonedBatch,
  findBatchForCorpus,
  saveNoteBatch,
  STILL_SAVING_LOOK_MS,
  summarizeExistingBatch,
  type MeetingExtraReminderInput,
  type NoteBatchCommitmentInput,
  type NoteBatchMentionInput,
  type NoteBatchParticipantInput,
  type SaveNoteBatchInput,
  type SaveNoteBatchOutput,
} from "@/lib/note-batch-save";
import { generateAndStoreContactBrief } from "@/lib/contact-brief";
import { sanitizeMentionPicks, type MentionPick } from "@/lib/mentions/mention-picks";
import { TOAST_COPY } from "@/lib/toast-copy";
import {
  getMeetingSession,
  getNoteBatchForUser,
  markMeetingSessionSaved,
  toNoteBatchMeeting,
} from "@/lib/meeting-sessions";
import type { NoteBatchMeeting } from "@/db/schema";
import { actionFailure } from "@/lib/action-failure";
import { sleep } from "@/lib/async";
import { isoDay } from "@/lib/dates";
import { reportAndContinue } from "@/lib/report-error";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import {
  confirmBulkCaptureInputSchema,
  ingestCaptureMediaInputSchema,
  parseBulkCaptureNotesInputSchema,
} from "@/lib/capture/action-input";

export type {
  BulkNoteDuplicate,
  BulkNotePersonPreview,
  SuggestedReminderPreview,
} from "@/lib/capture/types";

/**
 * Ingest voice / photos / calendar / email into normalized capture text.
 *
 * Audio, calendar and email files are read and dropped. Photos are also kept — shrunk,
 * stripped of metadata, and unattached until a save claims them — so the capture history
 * can show the original next to what was pulled out of it (see `src/lib/capture-photos.ts`).
 * The ids come back as `photos`; the panel hands them to `confirmBulkCapture`.
 */
export async function ingestCaptureMedia(rawInput: {
  text?: string;
  files?: CaptureMediaFile[];
}) {
  const parsed = parseInput(ingestCaptureMediaInputSchema, rawInput, "capture.ingestCaptureMedia");
  if (!parsed.ok) return { ok: false as const, error: parsed.error };
  const input = parsed.value;
  try {
    const userId = await requirePageUser("page.capture");
    await consumeBucket("capture", userId, RATE_LIMITS.capture);
    const hasText = Boolean(input.text?.trim());
    const hasFiles = Boolean(input.files?.length);
    if (!hasText && !hasFiles) {
      return { ok: false as const, error: "Add notes or upload a file first" };
    }

    // The panel checks this before encoding, but a non-browser caller can reach the action
    // directly — and an oversized body is truncated in transit rather than refused, so the
    // only alternative to an explicit error is a mystery parse failure. Measured on the
    // decoded bytes so the number matches the file the caller actually sent.
    const uploadBytes = (input.files ?? []).reduce(
      (sum, file) => sum + Math.floor((file.base64.length * 3) / 4),
      0
    );
    if (uploadBytes > CAPTURE_MAX_UPLOAD_BYTES) {
      return {
        ok: false as const,
        error: `That upload is ${formatUploadSize(uploadBytes)} — the limit is ${formatUploadSize(CAPTURE_MAX_UPLOAD_BYTES)}, so try fewer or smaller files`,
      };
    }

    // Kept alongside the transcription rather than after it: re-encoding and uploading eight
    // photos is seconds of work that has no reason to queue behind a model call. Settled,
    // not raced, so a transcription failure can still find and discard what was stored.
    const images = captureImageFiles(input.files);
    const [normalizedResult, storedResult] = await Promise.allSettled([
      normalizeCaptureInput(userId, {
        text: input.text,
        files: input.files,
      }),
      storeCapturePhotos(
        userId,
        images.map((img) => ({ filename: img.filename, base64: img.base64 }))
      ),
    ]);
    const photos: StoredCapturePhoto[] =
      storedResult.status === "fulfilled" ? storedResult.value : [];
    if (normalizedResult.status === "rejected") {
      // No text means nothing can be saved to claim these, so do not leave them for the
      // prune to find tomorrow.
      await discardCapturePhotos(
        userId,
        photos.map((p) => p.id)
      ).catch(() => {});
      throw normalizedResult.reason;
    }
    const normalized = normalizedResult.value;

    return {
      ok: true as const,
      text: normalized.text,
      hints: normalized.hints,
      sources: normalized.sources,
      transcriptionEngine: normalized.transcriptionEngine ?? null,
      photos,
      /** Photos that were read but could not be kept, so the panel can say so. */
      photosNotKept: Math.max(0, images.length - photos.length),
    };
  } catch (err) {
    // Data, not a throw — so never stripped in production. See `friendlyError`.
    return {
      ok: false as const,
      ...(await actionFailure(err, TOAST_COPY.fileReadFailed, "capture.ingest-capture-media")),
    };
  }
}

export type BulkParseOptions = {
  /** See `CaptureParseOptions.meetingSessionId` in `src/lib/capture-parse.ts`. */
  meetingSessionId?: string | null;
  /** Contacts named with `@`. Re-sanitised here: this is a server action, so it is a boundary. */
  mentionPicks?: MentionPick[] | null;
};

/**
 * Parse inside a request, for callers with no durable job behind them (the chat side
 * sheet, onboarding, `log-interaction-sheet.tsx`). The /capture page runs the same
 * pipeline through `runCaptureJobById` instead, so a reload does not lose the parse.
 */
export async function parseBulkCaptureNotes(
  rawNotes: string,
  rawHints?: CaptureParseHints | null,
  rawOpts: BulkParseOptions = {}
) {
  const parsed = parseInput(
    parseBulkCaptureNotesInputSchema,
    { notes: rawNotes, hints: rawHints, opts: rawOpts },
    "capture.parseBulkCaptureNotes"
  );
  if (!parsed.ok) return { ok: false as const, error: parsed.error };
  const { notes, hints } = parsed.value;
  const opts = parsed.value.opts ?? {};
  try {
    const userId = await requirePageUser("page.capture");
    await consumeBucket("capture", userId, RATE_LIMITS.capture);
    if (!notes.trim()) {
      return { ok: false as const, error: "Notes are required" };
    }
    const result = await runCaptureParse(userId, notes, hints, {
      meetingSessionId: opts.meetingSessionId,
      mentionPicks: sanitizeMentionPicks(opts.mentionPicks ?? []),
    });
    return { ok: true as const, ...result };
  } catch (err) {
    // Data, not a throw — so never stripped in production, and `toUserFacingError` put
    // raw text such as "Failed to parse AI JSON: {…" in front of the person verbatim.
    return {
      ok: false as const,
      ...(await actionFailure(err, TOAST_COPY.notesReadFailed, "capture.parse-bulk-capture-notes")),
    };
  }
}

/** How long after a save the same one can be sent again and find it. */
const AGAIN_WINDOW_MS = 60 * 60 * 1000;
/** Looks at one that is still being written before giving up on it: about 20 seconds of them. */
const STILL_SAVING_LOOKS = 13;

/**
 * The batch an earlier try of this save left: saved, or stopped part-way. Or none. One still being
 * written is waited for here, because in production the browser can't read why it was refused and
 * would only say that it couldn't be saved. A save of one person takes seconds.
 */
async function batchOfEarlierTry(userId: string, sourceHash: string, seedContactId: string | null) {
  const since = new Date(Date.now() - AGAIN_WINDOW_MS);
  const look = () => findBatchForCorpus(userId, sourceHash, since, seedContactId);
  // No save runs longer than this, so the writer died.
  const abandoned = (b: { createdAt: Date }) => Date.now() - b.createdAt.getTime() >= CAPTURE_CLAIM_STALE_MS;
  let batch = await look();
  for (let looks = 0; looks < STILL_SAVING_LOOKS && batch?.status === "saving" && !abandoned(batch); looks++) {
    await sleep(STILL_SAVING_LOOK_MS);
    batch = await look();
  }
  if (batch?.status === "saving" && abandoned(batch)) batch = await failAbandonedBatch(batch);
  if (batch?.status === "saving") throw new UserFacingError("That’s still being saved — try again in a minute");
  return batch;
}

/**
 * The note that keeps the log sheet's from being written: a person has one note of the same words,
 * however long ago it was. None when that is the note this same save made, and came back for.
 */
async function noteInTheWay(
  userId: string,
  sent: NoteBatchParticipantInput,
  batch: { sourceHash: string; anchorIso: string; seedContactId: string; again?: boolean }
) {
  const db = await getDb();
  const note = await db.query.interactions.findFirst({
    where: and(eq(interactions.userId, userId), eq(interactions.externalId, noteInteractionExternalId(batch.sourceHash, batch.seedContactId))),
    columns: { interactionType: true, interactionDate: true, noteBatchId: true },
  });
  if (!note) return null;
  // As `saveNoteBatch` picks it. A day alone is kept as noon, or as the time it was if that was
  // earlier, and both are still that day on the clock of the server that wrote it.
  const when = sent.interactionDate?.trim() || sent.parsed.interaction_date?.trim() || batch.anchorIso;
  const day = when.length <= 10 ? when : isoDay(new Date(when));
  const sameSave = batch.again && note.interactionType === (sent.interactionType || "meeting_note") && isoDay(note.interactionDate) === day;
  return sameSave ? null : note;
}

/** `alreadyLogged` is for the log sheet: its words are a note already, so nothing was saved. */
type ConfirmedCapture = SaveNoteBatchOutput & { alreadyLogged?: true };

export async function confirmBulkCapture(
  rawItems: NoteBatchParticipantInput[],
  rawBatch: {
    sourceHash: string;
    sourceText: string;
    anchorIso: string;
    anchorBasis: "note" | "hint" | "upload";
    entryPoint?: "capture" | "profile";
    seedContactId?: string | null;
    commitments: NoteBatchCommitmentInput[];
    mentions?: NoteBatchMentionInput[];
    skipped: RejectedCounts;
    /** Ids `ingestCaptureMedia` returned for this capture's photos. */
    photoIds?: string[];
    /** `ingestCaptureMedia`'s `sources` labels, for the history's icons. */
    sources?: string[];
    /** A recorded meeting being saved: which one, and the digest items ticked as reminders. */
    meeting?: { sessionId: string; extraReminders: MeetingExtraReminderInput[] } | null;
    /**
     * The same save, sent again because its answer was lost: it finds its batch, not makes another.
     * Only when everyone in it is already a contact: a try that died may have added a new person, and
     * this one would add them a second time.
     */
    again?: boolean;
  }
): Promise<ConfirmedCapture> {
  const parsed = parseInput(
    confirmBulkCaptureInputSchema,
    { items: rawItems, batch: rawBatch },
    "capture.confirmBulkCapture"
  );
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  // The participant's `parsed` note is checked against the parse's own schema and passed on
  // as sent, so the cast only restores the type the record check widened.
  const items = parsed.value.items as NoteBatchParticipantInput[];
  const batch = parsed.value.batch;
  const userId = await requirePageUser("page.capture");
  await consumeBucket("capture", userId, RATE_LIMITS.capture);
  // The hash is recomputed server-side: the client echoes sourceText, and a forged hash
  // could collide with (or evade) another note's dedupe keys.
  const sourceHash = hashSourceNote(batch.sourceText);
  if (sourceHash !== batch.sourceHash) throw new Error("Note text changed since parsing; re-run extraction");

  // The digest is read from the session, never taken from the client: it is what the
  // results page will show as "what this meeting was", and it must be what the model said.
  let meetingSummary: NoteBatchMeeting | null = null;
  if (batch.meeting) {
    const session = await getMeetingSession(userId, batch.meeting.sessionId);
    if (!session) throw new Error("That meeting no longer exists");
    if (session.status === "saved" && session.noteBatchId) {
      // A double-click, or a second tab. The first save is the save.
      const existing = await getNoteBatchForUser(userId, session.noteBatchId);
      if (existing) {
        return { batchId: existing.id, created: 0, updated: 0, contactIds: [], remindersCreated: 0, result: existing.result };
      }
    }
    if (!session.digest) throw new Error("Analyze the meeting before saving it");
    meetingSummary = toNoteBatchMeeting(session);
  }

  const earlier = batch.again ? await batchOfEarlierTry(userId, sourceHash, batch.seedContactId ?? null) : null;
  const alreadySaved = earlier?.status === "saved" ? summarizeExistingBatch(earlier) : null;

  // The log sheet doesn't show what came of a save, so nobody would see that its note was dropped.
  // Looked for after the wait above, so that a first try still being written has written its note.
  const person = batch.entryPoint === "profile" && items.length === 1 ? items[0].mergeContactId : null;
  const inTheWay =
    person && person === batch.seedContactId
      ? await noteInTheWay(userId, items[0], { sourceHash, anchorIso: batch.anchorIso, seedContactId: person, again: batch.again })
      : null;
  if (inTheWay) {
    // They are told to edit that note, and the answer that would have shown it may be the one that was lost.
    revalidatePath(`/contacts/${person}`);
    return { batchId: inTheWay.noteBatchId ?? "", created: 0, updated: 0, contactIds: [], remindersCreated: 0, result: emptyNoteBatchResult(), alreadyLogged: true };
  }

  const input: SaveNoteBatchInput = {
    sourceText: batch.sourceText,
    sourceHash,
    anchorIso: batch.anchorIso,
    anchorBasis: batch.anchorBasis,
    entryPoint: batch.entryPoint ?? "capture",
    seedContactId: batch.seedContactId ?? null,
    participants: items,
    commitments: batch.commitments,
    mentions: batch.mentions ?? [],
    skipped: batch.skipped,
    inputSources: captureSourceKinds([
      ...(batch.sources ?? []),
      ...(batch.photoIds?.length ? ["photos"] : []),
    ]),
    meeting:
      batch.meeting && meetingSummary
        ? { summary: meetingSummary, extraReminders: batch.meeting.extraReminders.slice(0, 40) }
        : null,
  };
  const out = alreadySaved ?? (await saveNoteBatch(userId, input, { resumeBatchId: earlier?.status === "failed" ? earlier.id : undefined }));

  // The reviewed-and-confirmed path has no capture job, so the batch id stands in for it: one
  // `capture_saved` per batch, however many times the action is reached.
  trackCaptureSaved(
    {
      id: out.batchId,
      userId,
      sourceKind: batch.meeting ? "meeting" : "messy",
      sources: [...(batch.sources ?? []), ...(batch.photoIds?.length ? ["photos"] : [])],
    },
    { created: out.created, updated: out.updated }
  );

  // After the save, not inside it: a photo is a record of where the notes came from, and a
  // failure to claim one must not roll back contacts and reminders the person just reviewed.
  if (batch.photoIds?.length) {
    await attachCapturePhotos(userId, out.batchId, batch.photoIds).catch(
      reportAndContinue({ where: "action.capture.attach-photos", userId }, 0)
    );
  }

  if (batch.meeting) {
    await markMeetingSessionSaved(userId, batch.meeting.sessionId, out.batchId);
  }

  // One person logged → fetch their photo before returning, so they arrive on the contact
  // with a face rather than a placeholder that fills in on some later page load. Only for
  // a single contact: a batch of them is what the background backfill is for, and one is
  // also the case where the missing face is most obvious. Before `revalidatePath` and not
  // in `after()`: scheduled later, the photo lands after the page it belongs on rendered.
  // The /capture page saves through `runCaptureJobById`, which does the same thing.
  // Not for a batch that was already saved: the try that saved it did this, and what follows.
  if (!alreadySaved && out.contactIds.length === 1) {
    const db = await getDb();
    await resolveAvatarNow(db, userId, out.contactIds[0], {
      persistRemote: downloadAndPersistAvatar,
      resolveLinkedIn: (id, url) => resolveLinkedInPhotoCached(id, url, userId),
    });
  }

  // The lib skipped embeddings and summaries (it must run outside a request scope for the
  // smoke suite); this is the request scope, so schedule them here.
  if (!alreadySaved) after(async () => {
    await kickEmbeddingBackfill(userId).catch(() => null);
    await kickWorkHistoryResearch(userId, linkedInCaptureContactIds(items, out.contactIds));
    for (const id of out.contactIds) {
      await generateAndStoreContactBrief(userId, id).catch(() => null);
    }
  });

  revalidatePath("/");
  revalidatePath("/dashboard");
  revalidatePath("/contacts");
  revalidatePath("/capture");
  revalidatePath("/reminders");
  revalidatePath("/graph");
  for (const id of out.contactIds) revalidatePath(`/contacts/${id}`);
  return out;
}

/**
 * One page of the capture history, newest first. `cursor` is the previous page's
 * `nextCursor`; omit it for the first page.
 */
export async function listCaptureHistory(
  cursor?: string | null,
  limit: number = CAPTURE_HISTORY_PAGE
): Promise<CaptureHistoryPage> {
  const userId = await requireUserId();
  return listCaptureHistoryFor(userId, { cursor, limit });
}
