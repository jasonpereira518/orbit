import { authErrorResponse, rateLimitGuard } from "@/lib/api/route-error";
import { sameOriginGuard } from "@/lib/api/same-origin";
import { NextResponse, after } from "next/server";
import { captureImageFiles, normalizeCaptureInput, type CaptureMediaFile } from "@/lib/capture-ingest";
import { discardCapturePhotos, storeCapturePhotos, type StoredCapturePhoto } from "@/lib/capture-photos";
import { CAPTURE_MAX_UPLOAD_BYTES, formatUploadSize } from "@/lib/capture-limits";
import {
  appendIngestedBlocks,
  appendSourceFileHashes,
  createCaptureJob,
  createCaptureJobWithId,
  discardCaptureJobRow,
  failCaptureJob,
  findPriorCapture,
  markCaptureJobTranscribed,
  queueCaptureJobRow,
  toCaptureJobView,
  getCaptureJobRow,
  setIngestingHints,
} from "@/lib/capture-jobs";
import { mergeHints } from "@/lib/capture/merge-hints";
import { assembleCaptureCorpus, runCaptureJobById } from "@/lib/capture-job-runner";
import { hashSourceNote } from "@/lib/suggested-reminder-utils";
import { sanitizeMentionPicks, type MentionPick } from "@/lib/mentions/mention-picks";
import type { CaptureJobSource } from "@/lib/capture/types";
import { isMissingAiApiKeyError, MISSING_AI_API_KEY_MESSAGE, withReference } from "@/lib/errors";
import { requireUserForSurface } from "@/lib/plan-guards";
import { RATE_LIMITS, consumeBucket } from "@/lib/rate-limit";
import { reportAndContinue, reportedFailure, theirRefusal } from "@/lib/report-error";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A full note's worth of OCR (`MAX_SCAN_PAGES` pages, three at a time) or a six-minute
// voice note, against whichever provider the user set — and, under `autoQueue`, the
// extraction that follows it in the same invocation.
export const maxDuration = 300;

const SOURCE_KINDS: CaptureJobSource[] = ["messy", "voice", "scan"];

/**
 * Media into a capture job: raw files in, a `transcribed` job out.
 *
 *   POST /api/capture/jobs   multipart/form-data
 *     sourceKind   messy | voice | scan
 *     text         optional — what was already typed, kept with the job
 *     files        one or more; audio, images, .ics, .eml, .txt
 *
 * NOT PDFs. Nothing here reads one — `normalizeCaptureInput` classifies by mime type and
 * `application/pdf` matches no branch, so a PDF that reaches this route is rejected by
 * name. They are rasterized to JPEG pages in the browser first, by
 * `src/lib/capture/prepare-upload.ts`, which is also where the per-request page budget is
 * spent. That is not an oversight to fix here: rasterizing client-side is what keeps ONE
 * transcription path across all three providers (see `rasterizePdf`).
 *     batchGroupId optional — one multi-file drop; suspends the one-review-at-a-time rule
 *     sourceLabel  optional — the original filename, for the queue row
 *     mentionPicks optional — JSON [{id,name}] the person picked with `@`
 *     autoQueue    optional — "1" to queue and start extraction in this same request
 *     fileHashes   optional — JSON ["<sha256 hex>", ...] of the ORIGINAL files this note is
 *                  read from, hashed in the browser before preparation. Stored on the job
 *                  (appended, on a later part) so the same file dropped again is recognised.
 *     jobId        optional — a uuid the browser minted for the job this request creates, so
 *                  Stop can discard it before the response has named it. First part only.
 *   x-orbit-capture: 1
 *
 * A route rather than a server action for the same two reasons the meeting chunk route
 * is: actions serialize per client (a transcription would block the page for its whole
 * duration), and raw multipart is a third smaller than base64 inside an action body.
 *
 * The transcription happens HERE, in this request, and the media is dropped when it ends
 * — the promise every other capture path makes. Because the row is inserted before the
 * work starts and the function runs to completion after the client disconnects, closing
 * the tab mid-transcription loses nothing: the next visit to /capture finds the job
 * `transcribed` with the text waiting. The custom header is the CSRF guard — a cross-site
 * form cannot set it, and a cross-site `fetch` that does is preflighted and refused.
 */
export async function POST(request: Request) {
  let userId: string;
  try {
    userId = await requireUserForSurface("page.capture");
  } catch (err) {
    return authErrorResponse(err, "Sign in to capture notes", "route.capture-jobs.gate");
  }

  const refused = sameOriginGuard(request, { message: "Cross-origin upload refused" });
  if (refused) return refused;
  if (request.headers.get("x-orbit-capture") !== "1") {
    return NextResponse.json({ error: "Missing capture header" }, { status: 400 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Malformed upload" }, { status: 400 });
  }
  const sourceKindRaw = String(form.get("sourceKind") ?? "messy");
  const sourceKind = (SOURCE_KINDS as string[]).includes(sourceKindRaw) ? (sourceKindRaw as CaptureJobSource) : "messy";
  const text = typeof form.get("text") === "string" ? String(form.get("text")) : "";
  const batchGroupId = typeof form.get("batchGroupId") === "string" ? String(form.get("batchGroupId")).trim().slice(0, 64) : "";
  const sourceLabel = typeof form.get("sourceLabel") === "string" ? String(form.get("sourceLabel")).trim().slice(0, 200) : "";
  const autoQueue = String(form.get("autoQueue") ?? "") === "1";
  // A capture too big for one request arrives in parts (`planUploadBatches`). The first
  // part creates the job and leaves it `ingesting`; each later part names it, and only the
  // part marked final moves it to `transcribed`. A lone request is first and final at once,
  // which is every caller that never heard of parts.
  const continueJobId = typeof form.get("continueJobId") === "string" ? String(form.get("continueJobId")).trim() : "";
  const isFinalPart = String(form.get("final") ?? "1") !== "0";
  const pageOffset = Number(form.get("pageOffset") ?? 0);
  const pageTotal = Number(form.get("pageTotal") ?? 0);
  const pageNumbering =
    Number.isInteger(pageOffset) && pageOffset > 0 && Number.isInteger(pageTotal) && pageTotal > 0
      ? { offset: pageOffset, total: pageTotal }
      : undefined;
  // A date read off the filename or the file's mtime. Offered as a HINT, never as the
  // anchor itself: `runCaptureParse` only falls back to `hints.eventDate` when the notes
  // carry no date of their own, so what the model reads in the file still wins.
  const anchorRaw = typeof form.get("anchorDate") === "string" ? String(form.get("anchorDate")).trim() : "";
  const anchorDate = /^\d{4}-\d{2}-\d{2}$/.test(anchorRaw) ? anchorRaw : "";
  let mentionPicks: MentionPick[] = [];
  if (typeof form.get("mentionPicks") === "string") {
    try {
      mentionPicks = sanitizeMentionPicks(JSON.parse(String(form.get("mentionPicks"))));
    } catch {
      // A malformed picks blob loses the links, not the upload. The note itself is what
      // the person spent effort on; refusing the whole capture over a JSON slip would
      // throw that away to protect an optional convenience.
      mentionPicks = [];
    }
  }
  // Malformed hashes cost the upload nothing: they are a convenience for next time, and
  // `cleanFileHashes` drops anything that is not a real one before it reaches the row.
  let fileHashes: unknown[] = [];
  if (typeof form.get("fileHashes") === "string") {
    try {
      const parsed: unknown = JSON.parse(String(form.get("fileHashes")));
      fileHashes = Array.isArray(parsed) ? parsed : [];
    } catch {
      fileHashes = [];
    }
  }
  const clientJobIdRaw = typeof form.get("jobId") === "string" ? String(form.get("jobId")).trim().toLowerCase() : "";
  const clientJobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clientJobIdRaw) ? clientJobIdRaw : "";
  const uploads = form.getAll("files").filter((f): f is File => f instanceof File);
  if (!uploads.length) {
    return NextResponse.json({ error: "Add a file first" }, { status: 400 });
  }

  const uploadBytes = uploads.reduce((sum, f) => sum + f.size, 0);
  if (uploadBytes > CAPTURE_MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        error: `That upload is ${formatUploadSize(uploadBytes)} — the limit is ${formatUploadSize(
          CAPTURE_MAX_UPLOAD_BYTES
        )}, so try fewer or smaller files`,
      },
      { status: 413 }
    );
  }

  // A later part must extend a job this user started, of the same kind, that is still
  // collecting. Anything else is a stale or forged id, and appending to it would put one
  // note's pages into another.
  const continued = continueJobId ? await getCaptureJobRow(userId, continueJobId) : null;
  if (continueJobId && (!continued || continued.status !== "ingesting" || continued.sourceKind !== sourceKind)) {
    return NextResponse.json({ error: "That upload was interrupted — try it again" }, { status: 409 });
  }

  const limited = await rateLimitGuard(() =>
    continued
      ? consumeBucket("captureParts", userId, RATE_LIMITS.captureParts)
      : consumeBucket("capture", userId, RATE_LIMITS.capture)
  );
  if (limited) return limited;

  const files: CaptureMediaFile[] = [];
  for (const f of uploads) {
    files.push({
      filename: f.name,
      mimeType: f.type || "application/octet-stream",
      base64: Buffer.from(await f.arrayBuffer()).toString("base64"),
    });
  }

  const jobInput = {
    sourceKind,
    status: "ingesting" as const,
    inputText: text,
    batchGroupId: batchGroupId || null,
    sourceLabel: sourceLabel || null,
    mentionPicks,
    sourceFileHashes: fileHashes,
  };
  const job =
    continued ??
    (clientJobId ? await createCaptureJobWithId(userId, clientJobId, jobInput) : await createCaptureJob(userId, jobInput));
  if (!job) {
    // The id is taken — almost always by the tombstone a Stop left because it beat this
    // insert (see `discardCaptureJobRow`). Nobody is waiting on this answer: the tab that
    // sent it has already aborted. Refusing before transcription is what saves the model call.
    return NextResponse.json({ error: "That upload was stopped" }, { status: 409 });
  }
  if (continued && fileHashes.length) await appendSourceFileHashes(continued.id, fileHashes);

  // Photos are kept (shrunk, stripped of metadata) so the capture history can show the page
  // next to what was pulled out of it — the same lifecycle `ingestCaptureMedia` gives them:
  // unattached now, claimed by the save, pruned if never saved. Settled, not raced, so a
  // transcription failure can still discard what was stored.
  const images = captureImageFiles(files);
  const [normalizedResult, storedResult] = await Promise.allSettled([
    normalizeCaptureInput(userId, { files, pageNumbering }),
    storeCapturePhotos(userId, images.map((img) => ({ filename: img.filename, base64: img.base64 }))),
  ]);
  const photos: StoredCapturePhoto[] = storedResult.status === "fulfilled" ? storedResult.value : [];
  try {
    if (normalizedResult.status === "rejected") {
      await discardCapturePhotos(userId, photos.map((p) => p.id)).catch(() => {});
      throw normalizedResult.reason;
    }
    const normalized = normalizedResult.value;
    await appendIngestedBlocks(
      job.id,
      normalized.text.trim() ? [{ text: normalized.text.trim(), source: normalized.sources.join(", ") || sourceKind }] : [],
      { sources: normalized.sources, transcriptionEngine: normalized.transcriptionEngine ?? null, photoIds: photos.map((p) => p.id) }
    );
    // The whole note's hints so far: earlier parts' (kept on the row) plus this one's.
    const noteHints = mergeHints(continued?.inputHints ?? {}, normalized.hints);
    if (isFinalPart) await markCaptureJobTranscribed(job.id);
    else await setIngestingHints(job.id, noteHints);

    // `autoQueue` collapses upload+Extract into one request, and it exists for arithmetic
    // rather than tidiness. Every file otherwise costs TWO `RATE_LIMITS.capture` tokens —
    // one here and one in `queueCaptureJob` — so a twelve-file drop needed 24 of the 30 a
    // minute allows, fifteen was exactly the ceiling, and the sixteenth file was refused
    // mid-drop. One token per file puts a realistic folder of meeting notes comfortably
    // inside the existing budget.
    //
    // Correct only for the fan-out path: "one file = one meeting" has no transcript-editing
    // step in between, because nobody is going to hand-edit twelve transcripts before
    // pressing Extract. The single-capture flow still queues separately, so its edit step
    // survives. `after` is valid in a Route Handler and inherits this route's maxDuration.
    if (autoQueue && isFinalPart) {
      // The text was already captured — a different file with the same words in it (a re-saved
      // doc, a re-exported PDF), which the browser's byte hash cannot see. Read it AGAIN is
      // the one thing this must not do: it is a model call for an answer the person already
      // has. So the job is dropped before it is queued, and the response says whose notes
      // they were. `force` is the person insisting; nothing in the fan-out sends it yet.
      const forced = String(form.get("force") ?? "") === "1";
      const current = await getCaptureJobRow(userId, job.id);
      const corpus = current ? assembleCaptureCorpus(current) : "";
      const prior = corpus && !forced ? await findPriorCapture(userId, hashSourceNote(corpus), job.id) : null;
      if (prior) {
        await discardCaptureJobRow(userId, job.id);
        await discardCapturePhotos(userId, photos.map((p) => p.id)).catch(() => {});
        const dropped = await getCaptureJobRow(userId, job.id);
        return NextResponse.json({
          ok: true,
          duplicate: { jobId: prior.jobId, capturedAt: prior.capturedAt.toISOString() },
          job: toCaptureJobView(dropped ?? job),
          text: normalized.text,
          hints: normalized.hints,
          sources: normalized.sources,
          transcriptionEngine: normalized.transcriptionEngine ?? null,
        });
      }
      const hints = anchorDate && !noteHints.eventDate
        ? { ...noteHints, eventDate: anchorDate }
        : noteHints;
      const queued = await queueCaptureJobRow(userId, job.id, { inputText: null, inputHints: hints });
      if (queued) after(() => runCaptureJobById(job.id).catch(() => null));
    }

    const fresh = await getCaptureJobRow(userId, job.id);
    return NextResponse.json({
      ok: true,
      job: toCaptureJobView(fresh ?? job),
      text: normalized.text,
      hints: normalized.hints,
      sources: normalized.sources,
      transcriptionEngine: normalized.transcriptionEngine ?? null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    const failure = isMissingAiApiKeyError(message)
      ? { error: MISSING_AI_API_KEY_MESSAGE, ref: null }
      : reportedFailure(err, "Couldn’t read that file — try again?", {
          where: "route.capture-jobs.ingest",
          userId,
          extra: { jobId: job.id, sourceKind },
        });
    // A row has no column for the code, so it rides in the words; readers take it off. One with a
    // code is shown as Orbit's own fault, so what the person can fix is kept without.
    const theirs = theirRefusal(err, failure.error) !== null;
    await failCaptureJob(job.id, theirs ? failure.error : withReference(failure.error, failure.ref)).catch(
      reportAndContinue({ where: "route.capture-jobs.fail-job", userId, extra: { jobId: job.id } }, undefined)
    );
    return NextResponse.json(
      { error: failure.error, jobId: job.id, ref: failure.ref },
      { status: isMissingAiApiKeyError(message) ? 422 : 502 }
    );
  }
}
