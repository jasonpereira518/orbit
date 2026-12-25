/**
 * Runs one capture job through whichever phase it is waiting on: `queued` → extraction,
 * `ready | reviewing` (after Save) → the contact write.
 *
 * Called from `after()` in the actions, from the internal run route, from a reader that
 * notices a stuck job, and from the stall cron — so it must assume nothing about request
 * scope: no `after()`, no `revalidatePath()`, no `requireUserId()`. It is also the only
 * writer of a job's outcome, and only while it holds the claim token.
 *
 * Idempotency of the save phase matters most. A crash between `saveNoteBatch`'s batch
 * insert and the job's `saved` stamp would re-run the save; `saveNoteBatch` dedupes
 * interactions and reminders by hash but creates contacts freely, so before saving the
 * runner (a) adopts a batch that already exists for this corpus and (b) re-runs duplicate
 * detection so a person created by the previous attempt is now an update, not a second row.
 */
import { splitMeetings } from "@/lib/capture/split-meetings";
import { combineCaptureResults, splitDecisions } from "@/lib/capture/combine-results";
import { DUPLICATE_TUNING } from "@/lib/decisions/catalog";
import { openEngines } from "@/lib/decisions/engine";
import { nameMergeVetoes, personCard } from "@/lib/decisions/duplicates";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { captureJobs, contacts, noteBatches, type CaptureSourceKind } from "@/db/schema";
import { runCaptureParse } from "@/lib/capture-parse";
import {
  claimCaptureJob,
  claimCaptureReview,
  closeDiscardedBatches,
  getCaptureJobById,
  getCaptureJobRow,
  heartbeatCaptureJob,
  releaseCaptureReview,
  settleCaptureJob,
  type CaptureJobRow,
} from "@/lib/capture-jobs";
import {
  acceptedPeople,
  defaultReminderKeys,
  opportunityChecked,
  opportunityKey,
  opportunityKindFor,
  peopleDecisions,
  reminderFactsFor,
  reminderTitleOverride,
  saveTimeMergeTarget,
  setAsidePeople,
} from "@/lib/capture/review-reducer";
import type { CaptureJobResult, CaptureJobStatus, CaptureParseResult, CaptureDecisions, CaptureSavedSummary } from "@/lib/capture/types";

import { resolveAvatarNow } from "@/lib/avatar-backfill";
import { downloadAndPersistAvatar } from "@/lib/contact-avatar";
import { resolveLinkedInPhotoCached } from "@/lib/shared-avatars";
import { generateAndStoreContactBrief } from "@/lib/contact-brief";
import { saveConfidentGranolaPeople, type GranolaJobHints } from "@/lib/connectors/granola-save";
import { buildDuplicateIndex, findDuplicateCandidatesIndexed, linkedinSlug, DUPLICATE_MERGE_CONFIDENCE } from "@/lib/duplicates";
import { kickEmbeddingBackfill } from "@/lib/embedding-backfill";
import { kickWorkHistoryResearch, linkedInCaptureContactIds } from "@/lib/work-history-research";
import { writeResearchedProfile } from "@/lib/web-research";
import { reportAndContinue, reportedFailure } from "@/lib/report-error";
import { upsertIgnoredPeople, type IgnoredPersonInput } from "@/lib/ignored-people";
import { getMeetingSession, getNoteBatchForUser, markMeetingSessionSaved, toNoteBatchMeeting } from "@/lib/meeting-sessions";
import { meetingExtrasFromDigest } from "@/lib/meeting-extras";
import { captureSourceKinds, planNameKey } from "@/lib/note-batches";
import { attachCapturePhotos } from "@/lib/capture-photos";
import { undoBatchPeople } from "@/lib/note-batch-people";
import {
  deleteNoteBatchForUser,
  saveNoteBatch,
  type MeetingExtraReminderInput,
  type NoteBatchCommitmentInput,
  type NoteBatchParticipantInput,
  type SaveNoteBatchInput,
  type SaveNoteBatchOptions,
  type SaveNoteBatchOutput,
} from "@/lib/note-batch-save";
import { hashSourceNote } from "@/lib/suggested-reminder-utils";
import { TOAST_COPY } from "@/lib/toast-copy";
import { trackCaptureFailed, trackCaptureSaved } from "@/lib/capture-events";
import { eventErrorKind } from "@/lib/event-error-kind";
import {
  MAX_PERSONAL_DETAILS,
  MAX_TAKEAWAYS,
  cleanLines,
  cleanWork,
  normalizePhone,
  normalizeWebsite,
  normalizeXHandle,
  summaryToTakeaways,
} from "@/lib/capture/person-enrichment";
import { recordMetAtEvent } from "@/lib/events/store";

export type CaptureRunnerDeps = {
  parse?: typeof runCaptureParse;
  save?: (userId: string, input: SaveNoteBatchInput, opts?: SaveNoteBatchOptions) => Promise<SaveNoteBatchOutput>;
  /** Post-save enrichment (embeddings, briefs). Off in the smoke suite. */
  enrich?: boolean;
  now?: Date;
};

const CORPUS_SEPARATOR = "\n\n---\n\n";

/** The text the model reads: what was typed, then every transcribed block in order. */
export function assembleCaptureCorpus(row: Pick<CaptureJobRow, "inputText" | "ingestedBlocks">): string {
  return [row.inputText?.trim(), ...(row.ingestedBlocks ?? []).map((b) => b.text.trim())]
    .filter((t): t is string => Boolean(t))
    .join(CORPUS_SEPARATOR);
}

export async function runCaptureJobById(id: string, deps: CaptureRunnerDeps = {}): Promise<CaptureJobRow | null> {
  const row = await getCaptureJobById(id);
  if (!row) return null;
  switch (row.status) {
    case "queued":
    case "extracting":
      return runExtraction(id, deps);
    case "saving":
      return runSave(id, deps);
    default:
      // ready/reviewing wait on the person; terminal rows are done. `saveCaptureJob`
      // moves a row to `saving` before kicking, so this never has to guess.
      return row;
  }
}

/** Thrown inside `runExtraction` when the claim is gone — see `claimWatch`. Never reported. */
class ClaimLostError extends Error {
  constructor() {
    super("capture job claim lost");
    this.name = "ClaimLostError";
  }
}

/**
 * A promise that never settles; awaiting it parks the caller for good (see `claimWatch`).
 * A FRESH one each time, never a shared constant: a module-level promise would hold every
 * parked continuation — and the parse state it closes over — for the life of the process.
 */
const parked = () => new Promise<void>(() => {});

/**
 * The heartbeat, wired so that losing the claim STOPS the parse rather than merely being
 * noticed at the end of it.
 *
 * The claim is lost when the person presses Stop or Start over (`discardCaptureJobRow`
 * clears the token) or another runner took a stale row. Either way every model call after
 * that point is billed to the person's key for a result nobody will see. Two things happen
 * at the first heartbeat that finds the claim gone:
 *
 *   1. `lost` rejects, and `runExtraction` races the parse against it, so the runner
 *      returns at once instead of waiting for the parse to finish.
 *   2. This and every later heartbeat PARKS — returns a promise that never settles. The
 *      parse awaits its heartbeat between model passes (`beat` in `src/lib/ai.ts`), and it
 *      swallows a heartbeat that throws, so throwing would not stop anything; one that
 *      never returns means the next pass is never started. A never-settling promise holds
 *      no timer or socket, so it keeps nothing alive — the parked chain is garbage once the
 *      runner has returned.
 *
 * A call already in flight when the claim goes (and the dates pass, which runs beside the
 * people parse without heartbeats) finishes; there is no signal to hand it. What this buys
 * is that nothing NEW starts.
 */
function claimWatch(id: string, token: string) {
  let gone = false;
  let reject!: (err: ClaimLostError) => void;
  const lost = new Promise<never>((_, rej) => {
    reject = rej;
  });
  // Handled here so a race that settles the other way never leaves an unhandled rejection.
  lost.catch(() => {});
  const heartbeat = async (): Promise<void> => {
    if (gone) return parked();
    const held = await heartbeatCaptureJob(id, token);
    if (held) return;
    gone = true;
    reject(new ClaimLostError());
    return parked();
  };
  return { heartbeat, lost };
}

async function runExtraction(id: string, deps: CaptureRunnerDeps): Promise<CaptureJobRow | null> {
  const claim = await claimCaptureJob(id, "extracting", { now: deps.now });
  if (!claim) return getCaptureJobById(id);
  const { row, token } = claim;
  const parse = deps.parse ?? runCaptureParse;
  const watch = claimWatch(id, token);

  try {
    const corpus = assembleCaptureCorpus(row);
    if (!corpus) throw new Error("Nothing to read yet");
    const parseOne = (text: string, hints: typeof row.inputHints) =>
      parse(row.userId, text, hints, {
        meetingSessionId: row.meetingSessionId,
        // The review flow: someone will look at these cards, so new people are worth a search.
        lookUpNewPeople: true,
        // Stored on the job rather than folded into `inputHints`, because a contact id is
        // not a parse hint — and anything on an AI-facing type eventually ends up in a prompt.
        mentionPicks: row.mentionPicks ?? [],
        // Logged from a person's page: the note is about them even when it only says "she".
        seedContactId: row.seedContactId,
        now: deps.now,
        // Keep the claim alive between the parse's model calls: a long two-pass parse used
        // to outlast CAPTURE_CLAIM_STALE_MS in silence and get re-claimed — and re-billed —
        // while still running. And stop between them once the claim is gone: `claimWatch`.
        onProgress: watch.heartbeat,
      });
    // A paste of several dated meetings is read one meeting at a time, each with its own
    // date, then folded into one review like a multi-file upload (`split-meetings.ts`).
    // Recordings, Granola notes and file bins are one note by construction.
    const meetings =
      !row.meetingSessionId && !row.ingestedBlocks?.length && !(row.inputHints as GranolaJobHints | null)?.granola
        ? splitMeetings(corpus, deps.now)
        : [];
    const parsed = await Promise.race([
      meetings.length
        ? Promise.all(
            meetings.map(async (m) => {
              const { sourceText, sourceHash, ...result } = await parseOne(m.text, { ...(row.inputHints ?? {}), eventDate: m.dateIso });
              return { label: m.label, sourceText, sourceHash, result };
            })
          ).then((parts) => {
            const combined = combineCaptureResults(parts);
            return { ...combined.result, sourceText: combined.sourceText, sourceHash: combined.sourceHash };
          })
        : parseOne(corpus, row.inputHints),
      watch.lost,
    ]);
    if (!(await heartbeatCaptureJob(id, token))) throw new ClaimLostError();
    const { sourceText, sourceHash, ...rest } = parsed;
    const granola = (row.inputHints as GranolaJobHints | null)?.granola;
    if (granola) {
      // A note picked from Granola: people already in Orbit are saved now, and only the new
      // ones (plus any dated commitments) wait for review. See `saveConfidentGranolaPeople`.
      const split = await saveConfidentGranolaPeople(row.userId, { result: parsed, text: sourceText, granola, now: deps.now ?? new Date() });
      const result: CaptureJobResult = {
        ...rest,
        // Each card carries its note, so a combined review that folds this job into another
        // still saves it as Granola's (see `granola` on `BulkNotePersonPreview`).
        items: split.remaining.map((item) => ({ ...item, granola })),
        ...(split.saved && !split.needsReview ? { saved: savedSummaryOf(split.saved, {}) } : {}),
      };
      await settleCaptureJob(id, token, {
        ...(split.needsReview || !split.saved
          ? { status: "ready" as const }
          : { status: "saved" as const, noteBatchId: split.saved.batchId }),
        result,
        sourceText,
        sourceHash,
        error: null,
      });
      for (const contactId of deps.enrich === false ? [] : (split.saved?.contactIds ?? [])) {
        await generateAndStoreContactBrief(row.userId, contactId).catch(
          reportAndContinue({ where: "job.capture.granola.brief", userId: row.userId, extra: { jobId: id } }, null)
        );
      }
      return getCaptureJobById(id);
    }
    const result: CaptureJobResult = rest;
    await settleCaptureJob(id, token, { status: "ready", result, sourceText, sourceHash, error: null });
  } catch (err) {
    // Stopped, not failed: the row is discarded (or someone else's now), and there is no
    // outcome to write — `settleCaptureJob` would refuse it anyway — and nothing to report.
    if (err instanceof ClaimLostError) return getCaptureJobById(id);
    // The job row keeps the person's copy; the real error is reported with its reference
    // so "Couldn’t read those notes" is never the only trace of what went wrong.
    const landed = await settleCaptureJob(id, token, {
      status: "failed",
      error: reportedFailure(err, TOAST_COPY.notesReadFailed, {
        where: "job.capture.parse",
        userId: row.userId,
        extra: { jobId: id, sourceKind: row.sourceKind },
      }).error,
    });
    // Only the runner that held the claim records the outcome; the claim token names the
    // attempt, so a re-run after a retry is a new failure and a replay is not.
    if (landed) trackCaptureFailed(row, "parse", eventErrorKind(err), token);
  }
  return getCaptureJobById(id);
}

async function runSave(id: string, deps: CaptureRunnerDeps): Promise<CaptureJobRow | null> {
  // `saveCaptureJob` already moved the row to `saving`; the claim here is what makes a
  // second runner (a re-kick, the sweep) a no-op unless the first went quiet.
  const claim = await claimCaptureJob(id, "saving", { now: deps.now });
  if (!claim) return getCaptureJobById(id);
  const { row, token } = claim;
  const save = deps.save ?? saveNoteBatch;

  try {
    if (!row.result || !row.sourceText || !row.sourceHash) throw new Error("Extract people before saving");
    const userId = row.userId;

    // An upload's combined review: every file is saved as its own capture, never as one.
    if (row.result.parts?.length) {
      await saveCombinedParts(row, token, deps);
      return getCaptureJobById(id);
    }

    // (a) What this job has saved already: the people written as they were checked, or a
    //     batch an attempt from before that left behind for this corpus. The window is the
    //     job's whole life, not the current claim: the batch predates the re-claim by
    //     definition. A `saved` batch is the answer; an open one is ADDED TO, never reported
    //     as the result — that is how a save that lost people on participant two used to
    //     read as "saved" with one person (audit H-05). The claim above is what rules out
    //     anybody else still writing it.
    const existing = row.noteBatchId
      ? await takeBackChanged(row, row.noteBatchId)
      : await findBatchForCorpus(userId, row.sourceHash, row.createdAt, row.id);

    let out: SaveNoteBatchOutput;
    // Who this save pulled from LinkedIn. Empty when the batch was already finished: the
    // attempt that finished it kicked them, and the Experience section's button covers a miss.
    let linkedInContactIds: string[] = [];
    if (existing?.status === "saved") {
      out = summarizeExistingBatch(existing);
    } else {
      const open = existing && isOpen(existing) ? existing : null;
      // A job in the review flow: the person ticked these reminders, so each is a follow-up they set.
      const input = { ...(await buildSaveInput(row, open)), trackFollowUps: true };
      out = await save(userId, input, open ? { resumeBatchId: open.id } : !existing && row.noteBatchId ? { batchId: row.noteBatchId } : {});
      const contactByKey = contactIdsByCard(row, out);
      const contactIdOf = (p: NoteBatchParticipantInput) => (p.key && contactByKey[p.key]) || "";
      // A card looked up while it was extracted already holds their career: write it from
      // the cached brief rather than paying for the same search again.
      const fromWeb = new Set<string>();
      for (const p of input.participants) {
        const contactId = contactIdOf(p);
        if (!p.webResearchKey || !contactId) continue;
        const written = await writeResearchedProfile(userId, contactId, p.webResearchKey).catch(() => false);
        if (written) fromWeb.add(contactId);
      }
      linkedInContactIds = linkedInCaptureContactIds(input.participants, input.participants.map(contactIdOf)).filter((id) => !fromWeb.has(id));
    }

    const saved = savedSummary(row, out);
    const result: CaptureJobResult = { ...row.result, saved };
    await settleCaptureJob(id, token, { status: "saved", noteBatchId: out.batchId, result, error: null });
    // The batch is written whether or not this runner still held the claim, so the fact is
    // recorded either way; the id is the job's, so a resumed save lands on the same row.
    trackCaptureSaved(row, { created: out.created, updated: out.updated });

    // The photos this capture was read from, claimed for its batch so the history can show
    // them. Idempotent: an attached photo is not claimable twice.
    // Everything below is follow-on work the save does not depend on, so a failure never
    // fails the save — but each is reported (throttled) instead of vanishing.
    const followOn = (step: string) => ({ where: `job.capture.save.${step}`, userId, extra: { jobId: id } });
    if (row.photoIds.length) {
      await attachCapturePhotos(userId, out.batchId, row.photoIds).catch(reportAndContinue(followOn("photos"), 0));
    }

    if (row.meetingSessionId) {
      await markMeetingSessionSaved(userId, row.meetingSessionId, out.batchId).catch(
        reportAndContinue(followOn("meeting"), null)
      );
    }

    // Opened from an event ("Log who you met"): everyone saved is now met there. A deleted
    // event refuses inside `recordMetAtEvent`, which costs the badge, never the save.
    if (row.eventId) {
      await recordMetAtEvent(userId, row.eventId, out.contactIds).catch(reportAndContinue(followOn("event"), 0));
    }

    await upsertIgnoredPeople(userId, ignoredRowsFor(row, out)).catch(reportAndContinue(followOn("ignored"), null));

    if (deps.enrich !== false) {
      // One person logged → fetch their photo now, so they arrive on the contact with a
      // face rather than a placeholder that fills in on some later page load. Only for a
      // single contact: a batch of them is what the background backfill is for, and one
      // is also the case where the missing face is most obvious.
      if (out.contactIds.length === 1) {
        const db = await getDb();
        await resolveAvatarNow(db, userId, out.contactIds[0], {
          persistRemote: downloadAndPersistAvatar,
          resolveLinkedIn: (id, url) => resolveLinkedInPhotoCached(id, url, userId),
        }).catch(reportAndContinue(followOn("avatar"), false));
      }

      await kickEmbeddingBackfill(userId).catch(reportAndContinue(followOn("embeddings"), null));
      // Their work history, found by web search in its own function (it takes minutes, and
      // rebuilds the search text and brief itself when it lands).
      await kickWorkHistoryResearch(userId, linkedInContactIds);
      for (const contactId of out.contactIds) {
        // `meter: false`: the capture itself was the metered click (`capture`), and a roster scan
        // can name more people than the `brief` bucket's window holds.
        await generateAndStoreContactBrief(userId, contactId, { meter: false }).catch(reportAndContinue(followOn("brief"), null));
      }
    }
  } catch (err) {
    const landed = await settleCaptureJob(id, token, {
      status: "failed",
      error: reportedFailure(err, "Couldn’t save those people — try again?", {
        where: "job.capture.save",
        userId: row.userId,
        extra: { jobId: id },
      }).error,
    });
    if (landed) {
      trackCaptureFailed(row, "save", err instanceof Error && err.message === "Extract people before saving" ? "not_extracted" : eventErrorKind(err), token);
    }
  }
  return getCaptureJobById(id);
}

// ---------------------------------------------------------------------------------------
// Saving people as they are checked

type NoteBatchRow = NonNullable<Awaited<ReturnType<typeof getNoteBatchForUser>>>;

/** Still being added to. `saved` and `undone` are finished. */
const isOpen = (batch: NoteBatchRow) => batch.status === "saving" || batch.status === "failed";

/** Who is kept, and as of when: what the batch has to match. Edits on an open card don't count. */
const verdicts = (row: CaptureJobRow) =>
  JSON.stringify(Object.entries(peopleDecisions(row.decisions)).map(([key, d]) => [key, d.decision, d.decidedAt]));

/**
 * Make what is saved match the cards decided so far, while the rest are still being checked.
 * Kicked after every decision, so somebody kept is in contacts before the next card is read,
 * and Back takes them out again.
 *
 * One runner per job, and it looks again before it stops, so a card decided while it was
 * writing is picked up by it and not by a second one beside it. A failure is reported and
 * costs nothing: the next card's run, or the last save, brings along whoever is missing.
 */
export async function saveCheckedPeople(id: string, deps: CaptureRunnerDeps = {}): Promise<void> {
  for (;;) {
    const claim = await claimCaptureReview(id, { now: deps.now });
    if (!claim) return;
    const { row, token } = claim;
    let failed = false;
    try {
      await writeCheckedPeople(row, deps);
    } catch (err) {
      failed = true;
      reportAndContinue({ where: "job.capture.save.checked", userId: row.userId, extra: { jobId: id } }, null)(err);
    }
    const now = (await releaseCaptureReview(id, token)) ?? (await getCaptureJobById(id));
    // Start over came in the middle: what was saved stays, as a finished capture.
    if (now?.status === "discarded") return closeDiscardedBatches(row.userId);
    // Save came in the middle, and is waiting for the claim just released.
    if (now?.status === "saving") return void (await runSave(id, deps));
    if (!now || failed || verdicts(now) === verdicts(row)) return;
  }
}

/** One pass: take back who is no longer kept, then save who is and isn't in yet. */
async function writeCheckedPeople(row: CaptureJobRow, deps: CaptureRunnerDeps): Promise<void> {
  if (!row.result || !row.sourceText || !row.sourceHash) return;
  if (row.result.parts?.length) {
    // An upload reviewed together: each file keeps its own capture, as the last save does.
    const parts = await partRows(row);
    for (const [n, part] of parts.entries()) {
      if (part?.result) await writeCheckedPeople({ ...part, decisions: splitDecisions(row.decisions, n, part.result.items) }, deps);
    }
    return;
  }

  const { userId } = row;
  const batch = row.noteBatchId ? await takeBackChanged(row, row.noteBatchId) : null;
  if (batch && !isOpen(batch)) return;
  const saved = new Set(batch?.result.participants.map((p) => p.key));
  const cards = acceptedPeople(row.result.items, row.decisions).filter(({ item }) => !saved.has(item.key));
  if (!cards.length) {
    // Everybody was taken back: no trace of a capture that holds nobody.
    if (batch && !saved.size) await deleteNoteBatchForUser(userId, batch.id);
    return;
  }

  // The id is on the job before the batch exists, so a crash between the two orphans nothing.
  const batchId = row.noteBatchId ?? randomUUID();
  if (!row.noteBatchId) {
    const db = await getDb();
    await db.update(captureJobs).set({ noteBatchId: batchId }).where(eq(captureJobs.id, row.id));
  }

  const only = Object.fromEntries(cards.map(({ item, decision }) => [item.key, decision]));
  const input = await buildSaveInput({ ...row, decisions: { ...row.decisions, people: only } }, batch);
  // The dates that are theirs, under the name their card has now. What is about nobody here,
  // the people only mentioned and the meeting's own items belong to the note as a whole, and
  // wait for the last save.
  const owners = cards.map(({ item, decision }) => {
    const name = decision.edits?.name?.trim() || item.parsed.name || "";
    return { name, keys: [name, item.parsed.name].map(planNameKey) };
  });
  const commitments = input.commitments.flatMap((c) => {
    const said = planNameKey(c.personName);
    const owner = said ? owners.find((o) => o.keys.includes(said)) : undefined;
    return owner ? [{ ...c, personName: owner.name }] : [];
  });
  await (deps.save ?? saveNoteBatch)(
    userId,
    { ...input, commitments, mentions: [], meeting: input.meeting && { ...input.meeting, extraReminders: [] }, trackFollowUps: true },
    { ...(batch ? { resumeBatchId: batch.id } : { batchId }), partial: true }
  );
}

/** The job's batch, less anybody whose card has changed since: set aside, reopened, or decided again. */
async function takeBackChanged(row: CaptureJobRow, batchId: string): Promise<NoteBatchRow | null> {
  const batch = await getNoteBatchForUser(row.userId, batchId);
  if (!batch || !isOpen(batch)) return batch;
  const decided = peopleDecisions(row.decisions);
  const { batch: now } = await undoBatchPeople(row.userId, batch.id, ({ key, stamp }) => {
    const card = key ? decided[key] : undefined;
    return Boolean(key) && (card?.decision !== "accept" || card.decidedAt !== stamp);
  });
  return now;
}

/** An upload's files, in the order its cards were numbered. */
async function partRows(row: CaptureJobRow): Promise<(CaptureJobRow | undefined)[]> {
  const ids = row.result!.parts!;
  const db = await getDb();
  const rows = await db.select().from(captureJobs).where(and(eq(captureJobs.userId, row.userId), inArray(captureJobs.id, ids)));
  return ids.map((id) => rows.find((r) => r.id === id));
}

/**
 * Undo on the saved page: take one person back out of a finished capture. Null when they are
 * not in it (any more). `kept` says they stay with whatever somebody has changed since.
 */
export async function undoSavedPerson(userId: string, jobId: string, contactId: string): Promise<{ row: CaptureJobRow; kept: boolean } | null> {
  const row = await getCaptureJobRow(userId, jobId);
  const saved = row?.result?.saved;
  if (!row?.result || !saved || row.status !== "saved" || !saved.contactIds.includes(contactId)) return null;

  // Last file first: a later one may have updated the contact an earlier one added.
  const batchIds = row.result.parts?.length ? (await partRows(row)).map((p) => p?.noteBatchId).reverse() : [row.noteBatchId];
  const outs = [];
  for (const id of batchIds) if (id) outs.push(await undoBatchPeople(userId, id, (p) => p.contactId === contactId));
  const taken = outs.flatMap((o) => o.taken);
  const kept = outs.some((o) => o.kept.length > 0);
  const outcome = kept ? "kept" : outs.some((o) => o.removed.length > 0) ? "removed" : "restored";

  const reminders = saved.reminders?.filter((r) => r.contactId !== contactId);
  const next: CaptureSavedSummary = {
    ...saved,
    created: Math.max(0, saved.created - taken.filter((p) => p.created).length),
    updated: Math.max(0, saved.updated - taken.filter((p) => !p.created).length),
    remindersCreated: reminders?.length ?? saved.remindersCreated,
    reminders,
    contactIds: saved.contactIds.filter((id) => id !== contactId),
    contactIdByKey: Object.fromEntries(Object.entries(saved.contactIdByKey).filter(([, id]) => id !== contactId)),
    takenBack: {
      ...saved.takenBack,
      ...Object.fromEntries(Object.entries(saved.contactIdByKey).filter(([, id]) => id === contactId).map(([key]) => [key, { outcome, contactId }])),
    },
  };
  const db = await getDb();
  const [updated] = await db
    .update(captureJobs)
    .set({ result: { ...row.result, saved: next }, updatedAt: new Date() })
    .where(and(eq(captureJobs.id, jobId), eq(captureJobs.userId, userId)))
    .returning();
  return updated ? { row: updated, kept } : null;
}

/** Statuses a part can be (re)saved from: untouched since the merge, or a save that stopped. */
const PART_SAVABLE = new Set<CaptureJobStatus>(["merged", "failed", "saving"]);

/**
 * Save an upload's combined review as one capture per file.
 *
 * The review is one deck, but the files are separate notes: each part job gets back the
 * decisions recorded against its cards (`splitDecisions`) and runs its own ordinary save, so
 * it becomes its own note batch with its own text, photos, history row and source label —
 * and inherits every guarantee `runSave` already has (resume after a crash, follow-ons).
 *
 * Re-runnable: a part already `saved` is only read back for the totals. A part whose cards
 * were all set aside, with no reminder ticked, writes nothing and stays `merged` (its file
 * hashes still say "already captured").
 */
async function saveCombinedParts(row: CaptureJobRow, token: string, deps: CaptureRunnerDeps): Promise<void> {
  const result = row.result!;
  const partIds = result.parts!;
  const db = await getDb();
  const parts = await partRows(row);

  const summaries: CaptureSavedSummary[] = [];
  const contactIdByKey: Record<string, string> = {};
  for (const [n, partId] of partIds.entries()) {
    let part = parts[n];
    if (!part?.result) continue;
    if (PART_SAVABLE.has(part.status)) {
      const decisions = splitDecisions(row.decisions, n, part.result.items);
      const keptReminders = decisions.reminders ? decisions.reminders.checked.length : part.result.suggestedReminders.length;
      if (!acceptedPeople(part.result.items, decisions).length && !keptReminders) {
        // Nothing to save, but somebody kept and then set aside may still be in it.
        await writeCheckedPeople({ ...part, decisions }, deps);
        continue;
      }
      await db
        .update(captureJobs)
        .set({ decisions, status: "saving", error: null, claimToken: null, updatedAt: new Date() })
        .where(and(eq(captureJobs.id, partId), inArray(captureJobs.status, [...PART_SAVABLE])));
      part = (await runSave(partId, deps)) ?? part;
    }
    if (part.status !== "saved") throw new Error(part.error ?? "One of the notes couldn’t be saved");
    const saved = part.result?.saved;
    if (!saved) continue;
    summaries.push(saved);
    for (const [key, contactId] of Object.entries(saved.contactIdByKey)) contactIdByKey[`n${n}:${key}`] = contactId;
  }

  const sum = (pick: (s: CaptureSavedSummary) => number) => summaries.reduce((t, s) => t + pick(s), 0);
  const saved: CaptureSavedSummary = {
    // The first file's capture: what the saved state's "open" link lands on.
    batchId: summaries[0]?.batchId ?? "",
    created: sum((s) => s.created),
    updated: sum((s) => s.updated),
    remindersCreated: sum((s) => s.remindersCreated),
    reminders: summaries.flatMap((s) => s.reminders ?? []),
    contactIds: [...new Set(summaries.flatMap((s) => s.contactIds))],
    contactIdByKey,
  };
  // No note batch of its own: each part points at the one it wrote.
  await settleCaptureJob(row.id, token, { status: "saved", noteBatchId: null, result: { ...result, saved }, error: null });
}

/**
 * The batch for this exact corpus, created since this job began: finished (`saved`) or an
 * attempt that did not finish (`failed`, or `saving` from a writer that died). An `undone`
 * batch is excluded on purpose — the person reverted it, and a resume must not bring it back.
 * So is one another job points at: the same notes read twice are two captures, and this one
 * must not finish (or report as its own) a batch the other is still adding people to.
 */
async function findBatchForCorpus(userId: string, sourceHash: string, since: Date, jobId: string) {
  const db = await getDb();
  const row = await db.query.noteBatches.findFirst({
    where: and(
      eq(noteBatches.userId, userId),
      eq(noteBatches.sourceHash, sourceHash),
      inArray(noteBatches.status, ["saved", "failed", "saving"]),
      gte(noteBatches.createdAt, since),
      sql`NOT EXISTS (SELECT 1 FROM capture_jobs j WHERE j.note_batch_id = ${noteBatches.id} AND j.id <> ${jobId}::uuid)`
    ),
    orderBy: [desc(noteBatches.createdAt)],
  });
  return row ?? null;
}

function summarizeExistingBatch(batch: NonNullable<Awaited<ReturnType<typeof getNoteBatchForUser>>>): SaveNoteBatchOutput {
  const result = batch.result;
  const participants = result?.participants ?? [];
  return {
    batchId: batch.id,
    created: participants.filter((p) => p.created).length,
    updated: participants.filter((p) => !p.created).length,
    contactIds: participants.map((p) => p.contactId),
    remindersCreated: result?.reminders.length ?? 0,
    result: result,
  };
}

/** What `buildSaveInput` needs from a job row, generalized to any caller holding a parse result. */
export type ParseSaveContext = {
  userId: string;
  result: CaptureParseResult;
  decisions: CaptureDecisions | null;
  sourceText: string;
  sourceHash: string | null;
  entryPoint: SaveNoteBatchInput["entryPoint"];
  seedContactId: string | null;
  inputSources: CaptureSourceKind[];
  meetingSessionId: string | null;
  /**
   * Contacts this capture itself added, earlier in the review. Left out of the duplicate
   * look-up: two cards the reader saw as two people stay two, however soon apart they save.
   */
  addedHere?: readonly string[];
};

/**
 * Decisions → what `saveNoteBatch` writes, for any caller holding a parse result.
 * `buildSaveInput` is the capture-job wrapper; the Drive import calls this directly.
 * Follow-up days and whether to remind come from closeness and relevance here, never from
 * the card.
 */
export async function saveInputFromParse(ctx: ParseSaveContext): Promise<SaveNoteBatchInput> {
  const result = ctx.result;
  const decisions = ctx.decisions ?? {};
  const accepted = acceptedPeople(result.items, decisions);

  // (b) Re-run duplicate detection for anyone still marked "create": a previous attempt
  // may have created them, and the contact list has moved on since the parse anyway.
  const needsCheck = accepted.filter((a) => !a.decision.mergeContactId);
  let index: ReturnType<typeof buildDuplicateIndex> | null = null;
  if (needsCheck.length) {
    const db = await getDb();
    const existing = await db.query.contacts.findMany({
      where: eq(contacts.userId, ctx.userId),
      columns: { id: true, fullName: true, email: true, linkedinUrl: true, xHandle: true, company: true, title: true },
    });
    index = buildDuplicateIndex(ctx.addedHere?.length ? existing.filter((c) => !ctx.addedHere!.includes(c.id)) : existing);
  }

  // Absent means "the defaults", exactly like the reminder ticks below: a job whose
  // decisions predate opportunities must keep everything the parse found, not silently
  // drop it all because the section is missing.
  // Both rules come from `review-reducer.ts`, where the summary reads them too. The kind is
  // the field extraction most often gets nearly right, and it is what a later search matches
  // on — so a correction made in the review has to reach the row, or the control was
  // decorative.
  const opportunityChoices = decisions.opportunities;

  // Edits applied, and the save-time duplicate look-up done, before anything is decided —
  // so the name-evidence folds among them can go to the decision model in one batch.
  const prepared = accepted.map(({ item, decision }) => {
    const edits = decision.edits ?? {};
    const parsed = {
      ...item.parsed,
      name: edits.name?.trim() || item.parsed.name,
      company: edits.company === undefined ? item.parsed.company : edits.company?.trim() || null,
      role: edits.role === undefined ? item.parsed.role : edits.role?.trim() || null,
      met_at: edits.metAt === undefined ? item.parsed.met_at : edits.metAt?.trim() || null,
      summary: edits.summary === undefined ? item.parsed.summary : edits.summary?.trim() || null,
      // The card's richer fields. Absent means "as parsed"; present is what the person left,
      // cleaned the same way the parse cleaned the model's version — the decision is stored
      // as the browser sent it, so this is the first place it is trusted.
      ...(edits.takeaways !== undefined
        ? { takeaways: cleanLines(edits.takeaways ?? [], MAX_TAKEAWAYS) }
        : edits.summary !== undefined
          ? { takeaways: summaryToTakeaways(edits.summary) }
          : {}),
      ...(edits.personalDetails !== undefined
        ? { personal_details: cleanLines(edits.personalDetails ?? [], MAX_PERSONAL_DETAILS) }
        : {}),
      ...(edits.work !== undefined ? { work: cleanWork(edits.work) } : {}),
      ...(edits.phone !== undefined ? { phone: normalizePhone(edits.phone) } : {}),
      ...(edits.xHandle !== undefined ? { x_handle: normalizeXHandle(edits.xHandle) } : {}),
      ...(edits.website !== undefined ? { website: normalizeWebsite(edits.website) } : {}),
      ...(edits.school !== undefined ? { school: edits.school?.trim().slice(0, 200) || null } : {}),
      ...(edits.industry !== undefined ? { industry: edits.industry?.trim().slice(0, 200) || null } : {}),
      ...(edits.location !== undefined ? { location: edits.location?.trim().slice(0, 200) || null } : {}),
      // An address or profile link that does not look like one is dropped, not saved: both
      // become identity keys, and a typo there would claim someone else's identity.
      ...(edits.email !== undefined
        ? { email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(edits.email?.trim() ?? "") ? edits.email!.trim().toLowerCase() : null }
        : {}),
      ...(edits.linkedinUrl !== undefined
        ? { linkedin_url: linkedinSlug(edits.linkedinUrl) ? edits.linkedinUrl!.trim() : null }
        : {}),
    };
    const top =
      !decision.mergeContactId && index
        ? findDuplicateCandidatesIndexed(index, {
            fullName: parsed.name,
            email: parsed.email,
            linkedinUrl: parsed.linkedin_url,
            company: parsed.company,
            title: parsed.role,
          })[0]
        : undefined;
    return { item, decision, parsed, top };
  });

  // (c) This fold is silent — the card said "new", and nobody sees the contact it lands in.
  // So one resting on a NAME (not an identifier) is checked first; a confident "different
  // people" saves the card as the new contact it said it was. Jev only.
  const vetoed = new Set<number>();
  const nameFolds = prepared
    .map((p, i) => ({ p, i }))
    .filter(
      ({ p }) =>
        p.top &&
        !p.top.strong &&
        saveTimeMergeTarget(p.item, p.decision, { id: p.top.contact.id, confidence: p.top.confidence }, DUPLICATE_MERGE_CONFIDENCE)
    );
  if (nameFolds.length) {
    const vetoes = await nameMergeVetoes(
      await openEngines(ctx.userId),
      nameFolds.map(({ p }) =>
        [
          personCard({ fullName: p.parsed.name, company: p.parsed.company, title: p.parsed.role, email: p.parsed.email }),
          personCard(p.top!.contact),
        ] as const
      ),
      DUPLICATE_TUNING.backgroundBudgetMs
    );
    nameFolds.forEach(({ i }, j) => {
      if (vetoes[j]) vetoed.add(i);
    });
  }

  const participants: NoteBatchParticipantInput[] = prepared.map(({ item, decision, parsed, top }, i) => {
    let mergeContactId = decision.mergeContactId;
    if (!mergeContactId && top && !vetoed.has(i)) {
      mergeContactId = saveTimeMergeTarget(
        item,
        decision,
        { id: top.contact.id, confidence: top.confidence },
        DUPLICATE_MERGE_CONFIDENCE
      );
    }
    const facts = reminderFactsFor(item, decision);
    return {
      notes: item.notes,
      webResearchKey: item.web?.key ?? null,
      ...(item.noteHash ? { sourceHash: item.noteHash } : {}),
      parsed,
      mergeContactId,
      createReminder: facts.createReminder,
      relationshipScore: facts.closeness,
      closenessChosen: decision.closenessChosen === true,
      tagNames: decision.tagNames?.length ? decision.tagNames : parsed.tags,
      // A rhythm the person stated outranks both the model's inference and the closeness
      // table — they said the interval out loud. `reminderFactsFor` applies it, so the
      // Save button's reminder count uses the same interval.
      followUpDays: facts.followUpDays,
      cadenceDays: item.cadence?.days ?? null,
      cadencePhrase: item.cadence?.phrase ?? null,
      interactionDate: item.interactionDate,
      interactionType: item.interactionType,
      // A Granola card: logged as Granola's, at the meeting's real time (a day-only date is
      // stored at noon), under the id the sync checks so it never logs the meeting twice.
      ...(item.granola
        ? {
            interactionDate: item.granola.meetingAt,
            externalIdBase: `granola:${item.granola.noteId}`,
            interactionSource: "granola",
          }
        : {}),
      // Opportunities belong to the card that produced them, so rejecting a person drops
      // theirs with them — `accepted` is already the filter. A per-opportunity untick from
      // the summary narrows it further.
      opportunities: (item.opportunities ?? [])
        .map((o, i) => ({ o, key: opportunityKey(item.key, i) }))
        .filter(({ key }) => opportunityChecked(opportunityChoices, key))
        .map(({ o, key }) => ({
          kind: opportunityKindFor(opportunityChoices, key, o.kind),
          label: o.label,
          direction: o.direction,
          sourceExcerpt: o.sourceExcerpt,
          rawDatePhrase: o.rawDatePhrase,
          confidenceScore: o.confidenceScore,
          dueDateIso: o.dueDateIso,
        })),
    };
  });

  const checked = new Set(decisions.reminders?.checked ?? defaultReminderKeys(result.suggestedReminders));
  const overrides = decisions.reminders?.overrides ?? {};
  const commitments: NoteBatchCommitmentInput[] = result.suggestedReminders
    .filter((s) => checked.has(s.key))
    .map((s) => {
      const o = overrides[s.key] ?? {};
      return {
        title: reminderTitleOverride(o.title, s.title) ?? s.title,
        description: s.description,
        rawDatePhrase: s.rawDatePhrase,
        yearInferred: s.yearInferred,
        personName: o.personName === undefined ? s.personName : o.personName,
        actionKind: s.actionKind,
        confidenceScore: s.confidenceScore,
        sourceExcerpt: s.sourceExcerpt,
        dateBasis: s.dateBasis,
        anchorIso: s.anchorIso,
        dueDateIso: o.dueDateIso ?? s.dueDateIso,
        origin: s.origin ?? "explicit",
        priority: s.priority,
        category: s.category,
        timingRationale: s.timingRationale,
        importanceReason: s.importanceReason,
      };
    });

  let meeting: SaveNoteBatchInput["meeting"] = null;
  if (ctx.meetingSessionId) {
    const session = await getMeetingSession(ctx.userId, ctx.meetingSessionId);
    if (!session) throw new Error("That meeting no longer exists");
    const summary = toNoteBatchMeeting(session);
    const extras = session.digest ? meetingExtrasFromDigest(session.digest) : [];
    const keys = new Set(decisions.meeting?.extraReminderKeys ?? extras.filter((e) => e.checkedByDefault).map((e) => e.key));
    const titles = decisions.meeting?.titles ?? {};
    const extraReminders: MeetingExtraReminderInput[] = extras
      .filter((e) => keys.has(e.key))
      .slice(0, 40)
      .map((e) => ({ kind: e.kind, title: titles[e.key]?.trim() || e.title, ownerName: e.ownerName, sourceExcerpt: e.sourceExcerpt }));
    meeting = { summary, extraReminders };
  }

  return {
    sourceText: ctx.sourceText,
    sourceHash: ctx.sourceHash ?? hashSourceNote(ctx.sourceText),
    anchorIso: result.anchorIso,
    anchorBasis: result.anchorBasis,
    entryPoint: ctx.entryPoint,
    seedContactId: ctx.seedContactId,
    participants,
    commitments,
    mentions: result.mentions.map((m) => ({
      text: m.text,
      context: m.context,
      nearPerson: m.nearPerson,
      contactId: m.contactId,
      confidence: m.confidence,
      matchedBy: m.matchedBy,
    })),
    skipped: result.suggestionsSkipped,
    // For the history's icons: what the notes arrived as. Typed text carries no label.
    inputSources: ctx.inputSources,
    meeting,
  };
}

/** `batch`: the job's own, when it already holds some of its people. */
export async function buildSaveInput(row: CaptureJobRow, batch: NoteBatchRow | null = null): Promise<SaveNoteBatchInput> {
  const cards = acceptedPeople(row.result!.items, row.decisions);
  const input = await saveInputFromParse({
    userId: row.userId,
    // `CaptureJobResult` is `CaptureParseResult` minus the corpus (stored separately on the
    // row as `sourceText`/`sourceHash`); put the corpus back so the shared shape is whole.
    result: { ...row.result!, sourceText: row.sourceText!, sourceHash: row.sourceHash ?? hashSourceNote(row.sourceText!) },
    decisions: row.decisions ?? null,
    sourceText: row.sourceText!,
    sourceHash: row.sourceHash ?? null,
    entryPoint: row.entryPoint,
    seedContactId: row.seedContactId,
    // For the history's icons: what the notes arrived as. Typed text carries no label.
    inputSources: captureSourceKinds([
      ...row.sources,
      ...(row.photoIds.length ? ["photos"] : []),
      ...(row.sourceKind === "voice" ? ["voice"] : []),
    ]),
    meetingSessionId: row.meetingSessionId,
    addedHere: batch?.result.participants.filter((p) => p.created).map((p) => p.contactId),
  });
  // One participant per accepted card, in card order.
  return { ...input, participants: input.participants.map((p, i) => ({ ...p, key: cards[i].item.key, stamp: cards[i].decision.decidedAt })) };
}

/** Which contact each card became: by key, or by order in a batch from before cards had one. */
function contactIdsByCard(row: CaptureJobRow, out: SaveNoteBatchOutput): Record<string, string> {
  const accepted = acceptedPeople(row.result!.items, row.decisions);
  const contactIdByKey: Record<string, string> = {};
  out.result.participants.forEach((p, i) => {
    const key = p.key ?? accepted[i]?.item.key;
    if (key) contactIdByKey[key] = p.contactId;
  });
  return contactIdByKey;
}

function savedSummary(row: CaptureJobRow, out: SaveNoteBatchOutput): CaptureSavedSummary {
  return savedSummaryOf(out, contactIdsByCard(row, out));
}

function savedSummaryOf(out: SaveNoteBatchOutput, contactIdByKey: Record<string, string>): CaptureSavedSummary {
  return {
    batchId: out.batchId,
    created: out.created,
    updated: out.updated,
    remindersCreated: out.remindersCreated,
    reminders: (out.result?.reminders ?? []).map(({ contactId, title, dueIso }) => ({ contactId, title, dueIso })),
    contactIds: out.contactIds,
    contactIdByKey,
  };
}

/** Rejected and skipped cards, the mentioned-only names, and whatever the save could not resolve. */
export function ignoredRowsFor(row: CaptureJobRow, out: SaveNoteBatchOutput): IgnoredPersonInput[] {
  const result = row.result!;
  const rows: IgnoredPersonInput[] = [];
  for (const { item, decision } of setAsidePeople(result.items, row.decisions)) {
    const name = decision.edits?.name?.trim() || item.parsed.name?.trim();
    if (!name) continue;
    rows.push({
      displayName: name,
      reason: decision.decision === "skip" ? "skipped" : "rejected",
      context: item.parsed.summary || item.notes,
      company: item.parsed.company,
      captureJobId: row.id,
      noteBatchId: out.batchId,
    });
  }
  for (const m of result.mentionedOnly ?? []) {
    rows.push({ displayName: m.name, reason: "mentioned", context: m.context, company: m.company, captureJobId: row.id, noteBatchId: out.batchId });
  }
  for (const m of out.result.unresolvedMentions) {
    rows.push({ displayName: m.text, reason: "mentioned", context: m.context, captureJobId: row.id, noteBatchId: out.batchId });
  }
  // Someone who was saved as a participant is not ignored, whatever else said their name.
  const savedNames = new Set(out.result.participants.map((p) => p.name.trim().toLowerCase()));
  return rows.filter((r) => !savedNames.has(r.displayName.trim().toLowerCase()));
}
