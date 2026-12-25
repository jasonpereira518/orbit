"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth";
import { friendlyError } from "@/lib/errors";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import type { CaptureParseHints } from "@/lib/ai";
import {
  bumpCaptureStallResumes,
  captureJobLooksStuck,
  closeDiscardedBatches,
  createCaptureJob,
  discardCaptureBatchRows,
  discardCaptureJobRow,
  failCaptureJob,
  findActiveCaptureJob,
  findActiveCaptureJobs,
  findCapturedFileRows,
  findJobBySourceHash,
  getCaptureJobRow,
  MAX_CAPTURE_STALL_RESUMES,
  queueCaptureJobRow,
  recordCaptureChoicesRow,
  recordCaptureDecisionRow,
  recordCaptureDecisionsBulkRow,
  restoreCaptureJobRow,
  savedPeopleNames,
  startCaptureSaveRow,
  mergeCaptureBatchRows,
  toCaptureJobView,
  type CaptureJobRow,
  type CaptureJobView,
} from "@/lib/capture-jobs";
import { runCaptureJobById, saveCheckedPeople, undoSavedPerson } from "@/lib/capture-job-runner";
import { getDb } from "@/db";
import { captureJobs } from "@/db/schema";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { MentionPick } from "@/lib/mentions/mention-picks";
import { acceptedPeople, firstPendingIndex } from "@/lib/capture/review-reducer";
import { ACTIVE_CAPTURE_JOB_STATUSES } from "@/lib/capture/types";
import type {
  CaptureDecision,
  CaptureDecisions,
  CaptureOpportunityChoices,
  CapturePendingCard,
  CaptureReminderChoices,
  CaptureJobSource,
} from "@/lib/capture/types";
import { actionFailure } from "@/lib/action-failure";
import { parseInput } from "@/lib/action";
import { discardCaptureJobSchema, queueCaptureJobSchema, recordCaptureChoicesSchema, recordCaptureDecisionSchema, recordCaptureDecisionsBulkSchema } from "@/lib/capture/job-input";
import { hashSourceNote } from "@/lib/suggested-reminder-utils";
import { assertEventOwnedBy } from "@/lib/events/store";

/**
 * The /capture page's contract with its durable job. Every export is async (one non-async
 * export breaks every export in a "use server" file), every result is data rather than a
 * throw (so the message survives production builds), and every read is scoped by user.
 *
 * The heavy work — parsing, saving — never runs inside these: they move the row and hand
 * it to `runCaptureJobById` in `after()`, so the request returns at once and the job
 * outlives the tab. Media uploads take the route at `/api/capture/jobs` instead, because
 * a server action would have to carry the bytes as base64 and would block the page's
 * other actions while transcribing.
 */

type Fail = { ok: false; error: string };
type Ok = { ok: true; job: CaptureJobView };
/**
 * `queueCaptureJob` declining to read notes it has already read. A `Fail` in shape — `ok`
 * false, with an `error` worded for a toast — so every caller written before this existed
 * still shows something sensible; the Extract button reads `duplicate` to offer "Extract
 * again", which re-calls with `force`.
 */
export type QueueDuplicate = Fail & { duplicate: { jobId: string; capturedAt: string } };

/** What the duplicate toast says. One place, so the button and any other caller agree. */
const DUPLICATE_NOTES_COPY = "You’ve already captured these notes";

function kick(id: string) {
  after(() => runCaptureJobById(id).catch(() => null));
}

/**
 * Save who has been checked so far, after the answer: the next card never waits for it. Only
 * a verdict that changes somebody's place in contacts asks for it. An edit on an open card,
 * or a skip before anybody was kept, has nothing to write; nor has the last card, which the
 * page follows with Save itself.
 */
function kickPeople(row: CaptureJobRow, verdicts: (CaptureDecision | CapturePendingCard | null)[]) {
  const items = row.result?.items ?? [];
  if (firstPendingIndex(items, row.decisions) === -1 && acceptedPeople(items, row.decisions).length) return;
  const kept = verdicts.some((d) => d && "decision" in d && d.decision === "accept");
  // An upload's files each hold their own batch, so the review itself cannot say.
  if (!kept && !row.noteBatchId && !row.result?.parts?.length) return;
  after(() => saveCheckedPeople(row.id).catch(() => null));
}

const JOB_ID = /^[0-9a-f-]{36}$/i;

/**
 * What the page hydrates from. `null` means "show the input UI".
 *
 * `preferId` (`/capture?job=`, a Recent captures row) opens that job when it is the caller's
 * and still open — including one file of a multi-file drop, which the newest-first resume
 * skips; the flow then shows its drop's queue and folds it into one review.
 */
export async function getActiveCaptureJob(preferId?: string | null): Promise<CaptureJobView | null> {
  const userId = await requireUserId();
  if (typeof preferId === "string" && JOB_ID.test(preferId)) {
    const picked = await getCaptureJobRow(userId, preferId);
    if (picked && (ACTIVE_CAPTURE_JOB_STATUSES.includes(picked.status) || picked.status === "failed")) {
      return toCaptureJobView(picked);
    }
  }
  const row = await findActiveCaptureJob(userId);
  return row ? toCaptureJobView(row) : null;
}

/**
 * Every job still reachable, for the multi-file queue. Bounded, because a page that renders
 * one row per job must not be handed an unbounded list.
 */
export async function getActiveCaptureJobs(limit = 25): Promise<CaptureJobView[]> {
  const userId = await requireUserId();
  const rows = await findActiveCaptureJobs(userId, Math.min(Math.max(1, limit), 50));
  return rows.map(toCaptureJobView);
}

/**
 * Discard a whole multi-file drop.
 *
 * Takes the batch id rather than "everything open" so Start over on one queue cannot throw
 * away a single capture the person left in another tab.
 */
/**
 * Fold an upload's files into one review, once every file is read. Null `job` means "not
 * yet" (a file is still being read) or "already done" (another tab or poll got there first).
 */
export async function mergeCaptureBatch(
  batchGroupId: string
): Promise<{ ok: true; job: CaptureJobView | null } | Fail> {
  try {
    const userId = await requireUserId();
    if (typeof batchGroupId !== "string" || !batchGroupId.trim()) {
      return { ok: false, error: "That upload is no longer open" };
    }
    const row = await mergeCaptureBatchRows(userId, batchGroupId.trim());
    return { ok: true, job: row ? toCaptureJobView(row) : null };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t put those notes together — try again?", "capture-jobs.merge-capture-batch") };
  }
}

export async function discardCaptureBatch(
  batchGroupId: string
): Promise<{ ok: true; discarded: number } | Fail> {
  try {
    const userId = await requireUserId();
    if (typeof batchGroupId !== "string" || !batchGroupId.trim()) {
      return { ok: false, error: "That batch is no longer open" };
    }
    const discarded = await discardCaptureBatchRows(userId, batchGroupId.trim());
    revalidatePath("/capture");
    return { ok: true, discarded };
  } catch (err) {
    return { ok: false, error: friendlyError(err, "Couldn’t discard those captures — try again?") };
  }
}

/**
 * The poll. `unchanged` when nothing moved since the client's copy, so the 1.5 s cadence
 * costs one indexed read and no payload. A stuck row is re-kicked from here — the person
 * looking at the page is the fastest resumer there is, and `internalFetch` from a preview
 * deployment lands on production, so this is the safety net that always works.
 */
export async function getCaptureJob(
  id: string,
  sinceUpdatedAt?: string | null
): Promise<Ok | { ok: true; unchanged: true } | Fail> {
  try {
    const userId = await requireUserId();
    const row = await getCaptureJobRow(userId, id);
    if (!row) return { ok: false, error: "That capture no longer exists" };
    if (captureJobLooksStuck(row)) {
      const resumes = await bumpCaptureStallResumes(row.id);
      if (resumes > MAX_CAPTURE_STALL_RESUMES) {
        await failCaptureJob(row.id, "Reading those notes stalled a few times and gave up — try extracting again.", {
          stage: "parse",
          errorKind: "stalled",
        });
      } else {
        kick(row.id);
      }
    }
    if (sinceUpdatedAt && row.updatedAt.toISOString() === sinceUpdatedAt) {
      return { ok: true, unchanged: true };
    }
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t check on that capture — try again?", "capture-jobs.get-capture-job") };
  }
}

/**
 * Which of these files (by `hashFileBytes`) this user has already captured.
 *
 * The notes sorter asks this once a drop is hashed and starts every match unticked, marked
 * "Already captured"; the single-file path in Messy Notes asks it before uploading at all.
 * Only matches come back — a hash nobody has seen is simply absent — and only from this
 * user's own jobs, so the answer can never say anything about anyone else's files.
 */
export async function findCapturedFiles(
  hashes: string[]
): Promise<{ ok: true; matches: Array<{ hash: string; jobId: string; capturedAt: string; label: string | null }> } | Fail> {
  try {
    const userId = await requireUserId();
    if (!Array.isArray(hashes) || !hashes.length) return { ok: true, matches: [] };
    return { ok: true, matches: await findCapturedFileRows(userId, hashes) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t check those files — try again?", "capture-jobs.find-captured-files") };
  }
}

/**
 * Extract pressed. Creates the row for text-only input, or queues the job a media upload
 * already created (the edited transcript replaces what was transcribed). Rate-limited
 * here, in request scope — never in the runner.
 *
 * Refuses notes this user has already extracted — the same text by `hashSourceNote`, the
 * hash the runner stamps on every job it reads — unless `force` is set, and says which job
 * has them (`QueueDuplicate`). Checked BEFORE the rate-limit token is spent: declining to
 * do the work should not cost the person a slot of the work.
 */
export async function queueCaptureJob(input: {
  jobId?: string | null;
  text: string;
  hints?: CaptureParseHints | null;
  sourceKind: CaptureJobSource;
  entryPoint?: "capture" | "profile";
  seedContactId?: string | null;
  meetingSessionId?: string | null;
  /** "Log who you met" opened from an event: the save marks every saved person as met on it. */
  eventId?: string | null;
  /** Set when this job is one file of a multi-file drop. Suspends the discard rule below. */
  batchGroupId?: string | null;
  sourceLabel?: string | null;
  mentionPicks?: MentionPick[] | null;
  /** Extract again: read these notes even though an identical capture already exists. */
  force?: boolean;
}): Promise<Ok | Fail | QueueDuplicate> {
  try {
    const userId = await requireUserId();
    const parsed = parseInput(queueCaptureJobSchema, input, "capture-jobs.queue-capture-job");
    if (!parsed.ok) return parsed;
    input = parsed.value;
    const text = input.text.trim();
    if (!text && !input.jobId) return { ok: false, error: "Notes are required" };

    if (text && !input.force) {
      const earlier = await findJobBySourceHash(userId, hashSourceNote(text), input.jobId);
      if (earlier) {
        return {
          ok: false,
          error: DUPLICATE_NOTES_COPY,
          duplicate: { jobId: earlier.id, capturedAt: earlier.createdAt.toISOString() },
        };
      }
    }

    await consumeBucket("capture", userId, RATE_LIMITS.capture);
    const eventId = input.eventId || null;
    if (eventId) await assertEventOwnedBy(userId, eventId);

    let row = input.jobId
      ? await queueCaptureJobRow(userId, input.jobId, {
          // An edited transcript supersedes the transcribed blocks: the corpus becomes the
          // text as the person left it, not the text plus what it was edited from.
          inputText: text || null,
          inputHints: input.hints ?? undefined,
          mentionPicks: input.mentionPicks ?? undefined,
        })
      : null;
    if (input.jobId && row) {
      // The transcript now lives in `input_text`; the blocks would double it.
      const db = await getDb();
      await db
        .update(captureJobs)
        .set(eventId ? { ingestedBlocks: [], eventId } : { ingestedBlocks: [] })
        .where(and(eq(captureJobs.id, row.id), eq(captureJobs.userId, userId)));
    }
    if (!row) {
      if (!text) return { ok: false, error: "Notes are required" };
      // Only one capture is in review at a time: a second Extract while one is waiting
      // would leave orphaned cards nobody can get back to.
      //
      // Suspended for a multi-file drop, and ONLY for one. The rule exists because a lone
      // Extract has no way back to the cards it displaced — there is no list of them. A
      // batch does: Recent captures lists the drop with a row per file (`listPendingCapturesFor`)
      // and opens it, so the twelve meeting notes somebody just uploaded are exactly what this
      // would otherwise delete eleven of.
      if (!input.batchGroupId) {
        const db = await getDb();
        await db
          .update(captureJobs)
          .set({ status: "discarded", updatedAt: new Date() })
          .where(
            and(
              eq(captureJobs.userId, userId),
              inArray(captureJobs.status, ["ready", "reviewing", "failed", "transcribed"]),
              // A row the public API enqueued (`sourceKind: "api"` — set ONLY by
              // src/app/api/v1/notes/route.ts, never client-forgeable; see the type's own
              // comment in src/lib/capture/types.ts) is exempt from this in-app rule. It is
              // not part of any drop, so discarding it here would be silent data loss with no
              // recourse, unlike the ordinary single card this rule is written for, which the
              // person just displaced themselves and can re-extract if they want it back.
              ne(captureJobs.sourceKind, "api")
            )
          );
        // Whoever was already checked in it is in contacts, and stays.
        await closeDiscardedBatches(userId);
      }
      row = await createCaptureJob(userId, {
        // `"api"` is reserved for src/app/api/v1/notes/route.ts alone — see the type's own
        // comment in src/lib/capture/types.ts. This action has no route boundary of its own
        // to enforce that at (it is a "use server" action, reachable by a crafted POST that
        // supplies any `CaptureJobSource` literal, `input.sourceKind` included), so the
        // coercion has to live here. Without it, a forged call could exempt its own row from
        // the discard rule below and make it immortal — `resumeStalledCaptureJobs`'s
        // retention purge only reaps `saved | failed | discarded`, never a `ready` row stuck
        // there by a fake exemption. `requireUserId()` above means a forger could only ever
        // do this to their OWN account, but "harmless to everyone else" is not the same as
        // "does not happen" — hence coercing rather than trusting the caller.
        sourceKind: input.sourceKind === "api" ? "messy" : input.sourceKind,
        status: "queued",
        inputText: text,
        inputHints: input.hints ?? null,
        entryPoint: input.entryPoint,
        seedContactId: input.seedContactId,
        meetingSessionId: input.meetingSessionId,
        eventId,
        batchGroupId: input.batchGroupId ?? null,
        sourceLabel: input.sourceLabel ?? null,
        mentionPicks: input.mentionPicks ?? null,
      });
    }
    kick(row.id);
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t start reading those notes — try again?", "capture-jobs.queue-capture-job") };
  }
}

/**
 * One card decided — or, as a `CapturePendingCard`, stored with no verdict: Back, and edits
 * made before deciding. Idempotent per (job, person).
 */
export async function recordCaptureDecision(
  jobId: string,
  personKey: string,
  decision: CaptureDecision | CapturePendingCard | null
): Promise<Ok | Fail> {
  const parsed = parseInput(
    recordCaptureDecisionSchema,
    { jobId, personKey, decision },
    "capture-jobs.record-capture-decision"
  );
  if (!parsed.ok) return parsed;
  try {
    const userId = await requireUserId();
    const row = await recordCaptureDecisionRow(
      userId,
      parsed.value.jobId,
      parsed.value.personKey,
      parsed.value.decision
    );
    if (!row) return { ok: false, error: "That capture is no longer open for review" };
    kickPeople(row, [parsed.value.decision]);
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t save that decision — it’ll be asked again", "capture-jobs.record-capture-decision") };
  }
}

/** Multiple cards decided at once; atomic bulk merge. */
export async function recordCaptureDecisionsBulk(
  jobId: string,
  decisions: Record<string, CaptureDecision>
): Promise<Ok | Fail> {
  try {
    const userId = await requireUserId();
    const parsed = parseInput(
      recordCaptureDecisionsBulkSchema,
      { jobId, decisions },
      "capture-jobs.record-capture-decisions-bulk"
    );
    if (!parsed.ok) return parsed;
    ({ jobId, decisions } = parsed.value);
    const row = await recordCaptureDecisionsBulkRow(userId, jobId, decisions);
    if (!row) return { ok: false, error: "That capture is no longer open for review" };
    kickPeople(row, Object.values(decisions));
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t save decisions — try again?", "capture-jobs.record-capture-decisions-bulk") };
  }
}

/** The summary's ticks: which dated commitments and meeting items become reminders. */
export async function recordCaptureChoices(
  jobId: string,
  choices: {
    reminders?: CaptureReminderChoices;
    meeting?: CaptureDecisions["meeting"];
    opportunities?: CaptureOpportunityChoices;
  }
): Promise<Ok | Fail> {
  try {
    const userId = await requireUserId();
    const parsed = parseInput(recordCaptureChoicesSchema, { jobId, choices }, "capture-jobs.record-capture-choices");
    if (!parsed.ok) return parsed;
    ({ jobId, choices } = parsed.value);
    const row = await recordCaptureChoicesRow(userId, jobId, choices);
    if (!row) return { ok: false, error: "That capture is no longer open for review" };
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t save that choice — try again?", "capture-jobs.record-capture-choices") };
  }
}

/**
 * Save pressed. Moves the row to `saving` and kicks the runner; a double-click, a second
 * tab or a reload mid-save all find the row already moved and simply return it.
 */
export async function saveCaptureJob(jobId: string): Promise<Ok | Fail> {
  try {
    const userId = await requireUserId();
    const moved = await startCaptureSaveRow(userId, jobId);
    const row = moved ?? (await getCaptureJobRow(userId, jobId));
    if (!row) return { ok: false, error: "That capture no longer exists" };
    if (moved) {
      if (!moved.result) {
        await failCaptureJob(moved.id, "Extract people before saving", { stage: "save", errorKind: "not_extracted" });
        return { ok: false, error: "Extract people before saving" };
      }
      kick(moved.id);
      revalidatePath("/capture");
      revalidatePath("/contacts");
      revalidatePath("/reminders");
    }
    return { ok: true, job: toCaptureJobView(moved ?? row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t save those people — try again?", "capture-jobs.save-capture-job") };
  }
}

/**
 * Undo beside one name on the saved page. `outcome` is what became of them: `kept` when
 * something about them has been changed since, and so was left as it is.
 */
export async function undoCapturedPerson(jobId: string, contactId: string): Promise<Ok | Fail> {
  try {
    const userId = await requireUserId();
    const known = [jobId, contactId].every((id) => typeof id === "string" && JOB_ID.test(id));
    const undone = known ? await undoSavedPerson(userId, jobId, contactId) : null;
    if (!undone) return { ok: false, error: "They’re no longer part of this capture" };
    revalidatePath("/contacts");
    revalidatePath("/reminders");
    return { ok: true, job: toCaptureJobView(undone.row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t undo that — try again?", "capture-jobs.undo-captured-person") };
  }
}

/**
 * Throw a job away. `opts.stopping` is Stop pressed on an upload whose request may not have
 * created the row yet: the id was minted in the browser, so a miss leaves a discarded
 * tombstone under it and the late insert gives up (see `discardCaptureJobRow`). Only a
 * well-formed uuid can be tombstoned — anything else is not an id this app ever minted.
 */
export async function discardCaptureJob(jobId: string, opts?: { stopping?: boolean }): Promise<{ ok: true; /** Already in contacts from it, and staying. */ saved: string[] } | Fail> {
  try {
    const userId = await requireUserId();
    const parsed = parseInput(discardCaptureJobSchema, { jobId, opts }, "capture-jobs.discard-capture-job");
    if (!parsed.ok) return parsed;
    ({ jobId, opts } = parsed.value);
    const tombstone =
      opts?.stopping === true && typeof jobId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId);
    const discarded = await discardCaptureJobRow(userId, jobId, { tombstone });
    revalidatePath("/capture");
    // ponytail: somebody still being written this second is missing from the sentence, not
    // from contacts. Wait for the runner here if anyone ever notices.
    return { ok: true, saved: discarded ? await savedPeopleNames(userId, jobId) : [] };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t clear that capture — try again?", "capture-jobs.discard-capture-job") };
  }
}

/** Undo on Start over's "Capture discarded": the capture comes back for review as it was left. */
export async function restoreCaptureJob(jobId: string): Promise<Ok | Fail> {
  try {
    const userId = await requireUserId();
    const row = typeof jobId === "string" && JOB_ID.test(jobId) ? await restoreCaptureJobRow(userId, jobId) : null;
    if (!row) return { ok: false, error: "That capture is no longer here" };
    revalidatePath("/capture");
    return { ok: true, job: toCaptureJobView(row) };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t bring that capture back — try again?", "capture-jobs.restore-capture-job") };
  }
}

/**
 * Discard from the stale-draft notice. Only a draft nobody is working on (`ready` or
 * `reviewing`): a save running in another tab (`saving`) must not be killed from here.
 * `discarded: false` means it had already moved on.
 */
export async function discardStaleDraft(jobId: string): Promise<{ ok: true; discarded: boolean } | Fail> {
  try {
    const userId = await requireUserId();
    if (!JOB_ID.test(jobId)) return { ok: false, error: "That draft is no longer here" };
    const discarded = await discardCaptureJobRow(userId, jobId, { onlyStatuses: ["ready", "reviewing"] });
    revalidatePath("/capture");
    return { ok: true, discarded };
  } catch (err) {
    return { ok: false, error: await actionFailure(err, "Couldn’t discard that draft — try again?", "capture-jobs.discard-stale-draft") };
  }
}
