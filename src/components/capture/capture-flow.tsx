"use client";

/**
 * The capture page, as a view over one durable job.
 *
 *   input → extracting → (resume) → review → summary → saving → saved
 *
 * The phase is derived from the job in the shared store (`lib/capture/job-store.ts`),
 * plus two local facts: "Extract was just pressed" (the animation must start on the
 * click, before the server has a row) and "the resume notice was dismissed". Everything
 * a reload must restore lives on the job; everything else is decoration.
 */
import { formatDay } from "@/lib/dates";
import type { CaptureParseHints } from "@/lib/ai";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  discardCaptureJob,
  queueCaptureJob,
  recordCaptureChoices,
  recordCaptureDecision,
  recordCaptureDecisionsBulk,
  restoreCaptureJob,
  saveCaptureJob,
} from "@/actions/capture-jobs";
import { analyzeMeetingSession, type MeetingAnalysis } from "@/actions/meetings";
import { CaptureResumeNotice } from "@/components/capture/capture-resume-notice";
import { CaptureSaved } from "@/components/capture/capture-saved";
import { CaptureSummary, choicesFromSuggestions, suggestionsFromChoices } from "@/components/capture/capture-summary";
import type { OpportunityReviewItem } from "@/lib/capture/types";
import { CAPTURE_MODES, CaptureTabs, capturePanelId, captureTabId, type CaptureMode } from "@/components/capture/capture-tabs";
import { InlineError } from "@/components/ui/error-card";
import { replaceSearchParam } from "@/components/ui/segmented-control";
import { NotesLibraryUpload } from "@/components/capture/notes-library-upload";
import type { DriveCaptureConfig } from "@/components/capture/drive-capture-button";
import { getActiveCaptureJobs, mergeCaptureBatch } from "@/actions/capture-jobs";
import { ExtractingStage } from "@/components/capture/extracting-stage";
import { IgnoredPeopleSection } from "@/components/capture/ignored-people-section";
import { MeetingCaptureTab } from "@/components/capture/meeting-capture-tab";
import { useMeetingFlow } from "@/components/capture/meeting-session";
import { MeetingSummaryCard, type SelectableMeetingItem } from "@/components/capture/meeting-summary-card";
import { MessyNotesCapture } from "@/components/capture/messy-notes-capture";
import { PersonDeck } from "@/components/capture/review/person-deck";
import { CloudNotesPicker } from "@/components/capture/cloud-notes-picker";
import type { CloudNotesState } from "@/actions/cloud-notes";
import { VoiceCapture } from "@/components/capture/voice-capture";
import type { SuggestionReviewItem } from "@/components/chat/bulk-notes-panel";
import { ContactQuotaNotice } from "@/components/contacts/contact-quota-notice";
import type { CaptureJobView } from "@/lib/capture-jobs";
import { clearCaptureJob, refreshCaptureJob, seedCaptureJob, useCaptureJob } from "@/lib/capture/job-store";
import { acceptedPeople, captureJobText, choicesFromOpportunities, clearVerdict, firstPendingIndex, initialPhaseFor, prefillJobFor, type CapturePhase } from "@/lib/capture/review-reducer";
import type { CaptureDecision, CaptureDecisions, CaptureJobSource, CapturePendingCard } from "@/lib/capture/types";
import { useCaptureIngest } from "@/lib/capture/use-capture-ingest";
import { captureDraftKey, clearCaptureDraft } from "@/lib/capture-draft";
import { activePicks, type MentionPick } from "@/lib/mentions/mention-picks";
import { aiDenialFromMessage } from "@/lib/ai-access-copy";
import { reportRequestError } from "@/lib/connectivity-store";
import { isCard } from "@/lib/error-card";
import { MISSING_AI_API_KEY_MESSAGE, UserFacingError, friendlyError, isMissingAiApiKeyError } from "@/lib/errors";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";
import { meetingExtrasFromDigest } from "@/lib/meeting-extras";
import type { ResumableMeeting } from "@/lib/meeting-sessions";
import type { NoteTool } from "@/components/capture/meeting-capture-panel";
import { DUR, DUR_MS, EASE_HOUSE } from "@/lib/motion";
import { runToastAction, toast } from "@/lib/toast";

const SOURCE_LABEL: Record<CaptureJobSource, string> = {
  messy: "your notes",
  voice: "a voice note",
  meeting: "a meeting",
  scan: "a scan",
  phone: "your phone",
  // A job the public API enqueued (POST /v1/notes) — shown on resume, since one of these
  // can now sit in `ready`/`reviewing` waiting for the person to open /capture themselves.
  api: "a note you sent in",
  granola: "a Granola note",
};

export function CaptureFlow({
  initialJob,
  initialJobs = [],
  initialContactId = null,
  initialContactName = null,
  defaultMode = "messy",
  hasApiKey = true,
  aiReason = null,
  canTranscribe = false,
  canUseMeetings = false,
  meetingsDeniedMessage = "",
  resumableMeeting = null,
  noteTool = null,
  ignoredCount = 0,
  quota,
  userId = null,
  history = null,
  canUseSync = false,
  drive = null,
  initialMeeting = null,
  candidateKey = null,
  cloudNotes = null,
  openCloudReview = false,
  showImports = false,
  showNotion = false,
  onSaved,
  variant = "capture",
}: {
  initialJob: CaptureJobView | null;
  /** Every reachable job, so a multi-file drop can render its queue. */
  initialJobs?: CaptureJobView[];
  initialContactId?: string | null;
  initialContactName?: string | null;
  /**
   * A calendar meeting (`/capture?event=`) or an Event (`/capture?eventId=`) to write up: the box
   * starts with its people seeded. `eventId` rides on the job so the save marks people as met.
   */
  initialMeeting?: { notes: string; hints: CaptureParseHints; eventId?: string | null } | null;
  /** An upcoming calendar event key to prefill/suggest on /meetings. */
  candidateKey?: string | null;
  defaultMode?: CaptureMode;
  hasApiKey?: boolean;
  /** The AI gate's reason when `hasApiKey` is false — which notice to show. */
  aiReason?: AiAccessDenial | null;
  canTranscribe?: boolean;
  /** Whether this plan has `meetings` (effective plan table). False shows an upgrade prompt instead of the recorder. */
  canUseMeetings?: boolean;
  /** `featureDenial("meetings", effective config)`, read on the server — this file is a client component and cannot import `@/lib/entitlements` (it reaches the database). */
  meetingsDeniedMessage?: string;
  resumableMeeting?: ResumableMeeting | null;
  /** /meetings: a connected note-taking app that can start a meeting. */
  noteTool?: NoteTool | null;
  ignoredCount?: number;
  quota?: { used: number; limit: number | null } | null;
  /** For the notes box's localStorage draft key. */
  userId?: string | null;
  /**
   * The capture history feed, shown under the input UI and under the "N people ready to
   * review" notice — opening /capture with drive docs waiting lands on that notice for one of
   * them, and the history is where the others are listed.
   */
  history?: React.ReactNode;
  /** Drive import is part of sync; with no plan for it the Drive button is not shown. */
  canUseSync?: boolean;
  /** Google Picker config, from the server's env. Any gap hides the Drive button. */
  drive?: DriveCaptureConfig | null;
  /** The Drive & OneDrive tab's state; null while the cloud-notes surface is not live for this viewer. */
  cloudNotes?: CloudNotesState | null;
  /** Open the "these look like meeting notes" dialog on arrival (the toast's and the bell's Review). */
  openCloudReview?: boolean;
  /** Show the Imports tab (the `page.imports` surface is live). Choosing it navigates to `/capture?mode=imports`. */
  showImports?: boolean;
  /** The Notes library's "From Notion" button; false while the Notion surface isn't live for this viewer. */
  showNotion?: boolean;
  /**
   * Embedded in onboarding: notes only (no mode tabs, no ignored-people list), and a save
   * hands back to the caller instead of showing the saved screen. The store is cleared
   * first, so coming back to the step later starts on an empty box.
   */
  onSaved?: () => void;
  /**
   * Where the flow is hosted. `"meetings"` is the recorder on /meetings: meeting mode only,
   * no tabs, and the only host that collects a finished recording's analysis. `"capture"`
   * is every other way in, with no Meeting tab.
   */
  variant?: "capture" | "meetings";
}) {
  const meetingsHost = variant === "meetings";
  const router = useRouter();
  const { job: storeJob } = useCaptureJob();
  // The server's job is shown on first paint and pushed into the store right after mount
  // (not during render: the store has other subscribers, and emitting mid-render is a
  // React error). After that the store is the truth — including "cleared".
  const seeded = useRef(false);
  useLayoutEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (initialJob) seedCaptureJob(initialJob, { force: true });
  }, [initialJob]);
  const anyJob = seeded.current ? storeJob : (storeJob ?? initialJob);
  // The store holds one job for the whole app. /meetings only shows a meeting's: a notes
  // capture someone left mid-review is Capture's to resume, not the recorder's to replace.
  const job = meetingsHost && anyJob?.sourceKind !== "meeting" ? null : anyJob;

  const meetingFlow = useMeetingFlow();
  const [mode, setMode] = useState<CaptureMode>(() => {
    if (meetingsHost) return "meeting";
    const initial =
      initialJob && (initialJob.status === "ingesting" || prefillJobFor(initialJob))
        ? tabForSource(initialJob.sourceKind)
        : defaultMode;
    // Capture has no Meeting tab: a failed meeting's text prefills the notes box instead.
    const opened = initial === "meeting" ? "messy" : initial;
    // A link into the Drive tab for someone the tab is not live for.
    return opened === "cloud" && !cloudNotes ? "messy" : opened;
  });
  /**
   * Every open job, so a multi-file drop can be folded into one review once it is read. The
   * queue itself is shown by Recent captures (`capture-history-list.tsx`), which lists every
   * drop; this state only drives the fold and the auto-open of the newest drop.
   *
   * Polled separately from the single-job store rather than folded into it: that store holds
   * exactly one job by design and has other subscribers, and widening it to a collection
   * would change what every one of them reads. This is additive and disappears when there is
   * only one job.
   */
  const [queue, setQueue] = useState<CaptureJobView[]>(initialJobs);
  /** After a sorted multi-note upload settles: pull its jobs in (and refresh the list that shows them). */
  const refreshQueue = useCallback(() => {
    void getActiveCaptureJobs()
      .then(setQueue)
      .catch(() => null);
    router.refresh();
  }, [router]);
  /**
   * ONE upload's jobs, not every job that is still open.
   *
   * `getActiveCaptureJobs` returns everything reachable, which can span two folder drops and
   * a lone Extract — the batch rule in `queueCaptureJob` stops a batch discarding its
   * siblings, so several can be open at once. One drop is folded and reviewed at a time;
   * the others wait as their own cards in Recent captures.
   *
   * The active job's batch wins, so opening an older drop from that list (`?job=`) folds
   * that drop rather than the newest.
   */
  const activeBatchId =
    queue.find((j) => j.id === job?.id)?.batchGroupId ??
    queue.find((j) => j.batchGroupId)?.batchGroupId ??
    null;
  const batchJobs = activeBatchId
    ? queue.filter((j) => j.batchGroupId === activeBatchId)
    : [];
  const queueBusy = batchJobs.some((j) =>
    ["ingesting", "transcribed", "queued", "extracting", "saving"].includes(j.status)
  );
  useEffect(() => {
    if (batchJobs.length <= 1 || !queueBusy) return;
    let alive = true;
    const t = setInterval(() => {
      void getActiveCaptureJobs()
        .then((rows) => {
          if (alive) setQueue(rows);
        })
        .catch(() => null);
    }, 2500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [batchJobs.length, queueBusy]);

  // Every file read: fold the upload into one review. The server claims the ready files, so
  // a second tab or a repeat of this effect gets null and does nothing. The combined job
  // becomes the page's job, which lands on "N people ready to review".
  const batchReadyCount = batchJobs.filter((j) => j.status === "ready").length;
  const mergingRef = useRef<string | null>(null);
  // Read inside the effect, not a dependency: the page's job changing must not re-fire it.
  const jobRef = useRef(job);
  useEffect(() => {
    jobRef.current = job;
  }, [job]);
  useEffect(() => {
    if (!activeBatchId || queueBusy || batchReadyCount === 0) return;
    if (mergingRef.current === activeBatchId) return;
    mergingRef.current = activeBatchId;
    const batchId = activeBatchId;
    void mergeCaptureBatch(batchId)
      .then((res) => {
        if (!res.ok) {
          toast.failure(res);
          return;
        }
        // Never over the top of a single capture someone is in the middle of reviewing;
        // the combined job waits in the queue and resumes once that one is done.
        const current = jobRef.current;
        const midReview = current && !current.batchGroupId && ["ready", "reviewing", "saving"].includes(current.status);
        if (res.job && !midReview) seedCaptureJob(res.job, { force: true });
        return getActiveCaptureJobs().then(setQueue);
      })
      .catch(() => null)
      .finally(() => {
        if (mergingRef.current === batchId) mergingRef.current = null;
      });
  }, [activeBatchId, queueBusy, batchReadyCount]);

  const [pendingStart, setPendingStart] = useState(false);
  const [reviewOpened, setReviewOpened] = useState(false);
  const [foundHold, setFoundHold] = useState(false);
  const [meetingAnalysis, setMeetingAnalysis] = useState<MeetingAnalysis | null>(null);

  const prefill = prefillJobFor(initialJob);
  const prefillText = prefill ? captureJobText(prefill) : "";
  // A resumed job is not this event's debrief, so it never inherits the event.
  const debriefEventId = prefill ? null : (initialMeeting?.eventId ?? null);

  const messy = useCaptureIngest({
    sourceKind: "messy",
    hasApiKey,
    aiReason,
    initialNotes: prefill && prefill.sourceKind !== "voice" ? prefillText : (initialMeeting?.notes ?? ""),
    initialHints: prefill ? null : (initialMeeting?.hints ?? null),
    initialJobId: prefill && prefill.sourceKind !== "voice" ? prefill.id : null,
    onAutoExtract: (text, hints, jobId) => void startExtraction({ text, hints, jobId, sourceKind: "messy" }),
  });
  const voice = useCaptureIngest({
    sourceKind: "voice",
    hasApiKey,
    aiReason,
    initialNotes: prefill && prefill.sourceKind === "voice" ? prefillText : "",
    initialJobId: prefill && prefill.sourceKind === "voice" ? prefill.id : null,
  });

  // ── Phase ───────────────────────────────────────────────────────────────────────────
  const phase: CapturePhase = useMemo(() => {
    if (pendingStart) return "extracting";
    const base = initialPhaseFor(job);
    if (base === "resume" && reviewOpened) return "review";
    return base;
  }, [job, pendingStart, reviewOpened]);

  // Extraction just landed: hold the "Found N" beat, then open the cards.
  const prevStatus = useRef(job?.status);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = job?.status;
    if (job?.status === "ready" && (was === "extracting" || was === "queued")) {
      setFoundHold(true);
      const t = window.setTimeout(() => {
        setFoundHold(false);
        setReviewOpened(true);
      }, DUR_MS.slow + 350);
      return () => window.clearTimeout(t);
    }
    if (job?.status !== "ready") setReviewOpened(false);
  }, [job?.status]);

  // A meeting job that was reloaded: recover the digest for the header card (cheap — the
  // digest is stored; no model call without `force`).
  useEffect(() => {
    if (!job?.meetingSessionId || meetingAnalysis) return;
    if (!["ready", "reviewing", "saving", "saved"].includes(job.status)) return;
    let cancelled = false;
    void analyzeMeetingSession(job.meetingSessionId).then((res) => {
      if (!cancelled && res.ok) setMeetingAnalysis(res.analysis);
    });
    return () => {
      cancelled = true;
    };
  }, [job?.meetingSessionId, job?.status, meetingAnalysis]);

  // ── Actions ─────────────────────────────────────────────────────────────────────────
  /**
   * Stop pressed while Extract's own request was still out — there is no job id to discard
   * yet. Remembered here and honoured the moment the id arrives (see `startExtraction`).
   *
   * By attempt number rather than a boolean: Stop and then Extract again before the first
   * request returns is two attempts in flight, and a flag the second one reset would let the
   * first one's job survive the Stop that was meant for it.
   */
  const extractAttemptRef = useRef(0);
  const stoppedAttemptRef = useRef(0);
  type ExtractionInput = { text: string; hints: Parameters<typeof queueCaptureJob>[0]["hints"]; jobId: string | null; sourceKind: CaptureJobSource; meetingSessionId?: string | null; mentionPicks?: MentionPick[]; force?: boolean };
  /** The duplicate toast's "Extract again" calls back in through this; synced below. */
  const startExtractionRef = useRef<((input: ExtractionInput) => Promise<void>) | null>(null);
  const startExtraction = useCallback(
    async (input: ExtractionInput) => {
      if (!input.text.trim() && !input.jobId) return;
      const attempt = ++extractAttemptRef.current;
      setPendingStart(true);
      setReviewOpened(false);
      const res = await queueCaptureJob({
        jobId: input.jobId,
        text: input.text,
        hints: input.hints,
        sourceKind: input.sourceKind,
        entryPoint: initialContactId ? "profile" : "capture",
        seedContactId: initialContactId,
        meetingSessionId: input.meetingSessionId ?? null,
        eventId: input.sourceKind === "meeting" ? null : debriefEventId,
        // Only the picks whose token is still in the text. The registry is append-only, so
        // a name the user typed and then deleted is still in it — and sending that would
        // link a note to somebody they took back out on purpose.
        mentionPicks: activePicks(input.text, input.mentionPicks ?? []),
        force: input.force,
      }).catch((err: unknown) => {
        // The request never reached Orbit (no network, or it dropped on the way). Nothing was
        // queued, so the reading screen must not stay up claiming the job "keeps going":
        // back to the notes, which are still in the box.
        if (stoppedAttemptRef.current !== attempt) {
          setPendingStart(false);
          const copy = "Couldn’t reach Orbit — your note is safe. Try again";
          toast.error(reportRequestError(err) ? copy : friendlyError(err, copy));
        }
        return null;
      });
      if (!res) return;
      if (stoppedAttemptRef.current === attempt) {
        // Stopped before the job had an id. It has one now; discard it, and say nothing —
        // the page already went back to the notes when Stop was pressed.
        if (res.ok) void discardCaptureJob(res.job.id);
        return;
      }
      if (!res.ok && "duplicate" in res) {
        setPendingStart(false);
        const when = formatDay(res.duplicate.capturedAt);
        toast.message(res.error, {
          description: `First extracted on ${when}`,
          action: { label: "Extract again", onClick: () => void startExtractionRef.current?.({ ...input, force: true }) },
        });
        return;
      }
      if (!res.ok) {
        setPendingStart(false);
        const denial = aiDenialFromMessage(res.error);
        if (denial) {
          messy.noteAiRefusal(res.error);
          voice.noteAiRefusal(res.error);
        }
        // The gate's own words (allowance spent, payment clearing) say more than the generic
        // key message; any other key-shaped error reads as the plain missing-key case.
        const words =
          denial && denial !== "key_required"
            ? res.error
            : isMissingAiApiKeyError(res.error)
              ? MISSING_AI_API_KEY_MESSAGE
              : res.error;
        toast.failure({ error: words, ref: res.ref });
        return;
      }
      seedCaptureJob(res.job, { force: true });
      setPendingStart(false);
      // Extracted means decided: the draft's job is done.
      if (userId && input.sourceKind === "messy") clearCaptureDraft(window.localStorage, captureDraftKey(userId, initialContactId));
    },
    [initialContactId, messy, voice, userId, debriefEventId]
  );
  useEffect(() => {
    startExtractionRef.current = startExtraction;
  }, [startExtraction]);

  /**
   * Stop on the reading stage: discard the job and go back to the input — with the notes
   * still in the box. Unlike Start over, nothing the person wrote is reset; Stop cancels the
   * reading, not the note. The runner notices at its next heartbeat and stops before its
   * next model pass (`claimWatch` in capture-job-runner.ts).
   */
  const stopExtraction = useCallback(() => {
    if (pendingStart) {
      stoppedAttemptRef.current = extractAttemptRef.current;
      setPendingStart(false);
      return;
    }
    const id = job?.id;
    clearCaptureJob();
    setReviewOpened(false);
    if (id) void discardCaptureJob(id);
  }, [pendingStart, job?.id]);

  /**
   * Try again on an extraction failure: re-queue the SAME row (`queueCaptureJobRow` accepts
   * `failed`) with what is in the box now — or, when the box is empty (a meeting, or a
   * failure seen from another tab), the text the job still holds. Blank text is refused here
   * (and the button is hidden): the action writes `text || null` over `input_text`, so a
   * blank retry would wipe the stored text and queue nothing to extract.
   */
  const retryExtraction = useCallback(() => {
    if (!job || job.result) return;
    const ingest = job.sourceKind === "voice" ? voice : messy;
    const fromBox = Boolean(ingest.notes.trim());
    const text = fromBox ? ingest.notes : captureJobText(job);
    if (!text.trim()) return;
    void startExtraction({
      text,
      hints: fromBox ? ingest.hints : null, // null keeps the row's stored hints
      jobId: job.id,
      sourceKind: job.sourceKind,
      meetingSessionId: job.meetingSessionId,
      mentionPicks: fromBox ? ingest.mentionPicks : job.mentionPicks,
    });
  }, [job, messy, voice, startExtraction]);

  const retryBox = job?.sourceKind === "voice" ? voice : messy;
  const canRetry = Boolean(job && !job.result && (retryBox.notes.trim() || captureJobText(job).trim()));

  const save = useCallback(async (jobId: string) => {
    const res = await saveCaptureJob(jobId);
    if (!res.ok) {
      toast.failure(res);
      return;
    }
    seedCaptureJob(res.job, { force: true });
  }, []);

  const applyDecision = useCallback(
    (key: string, decision: CaptureDecision | CapturePendingCard) => {
      if (!job) return;
      const people = { ...(job.decisions.people ?? {}), [key]: decision };
      const decisions: CaptureDecisions = { ...job.decisions, people };
      seedCaptureJob({ ...job, decisions, status: "reviewing", updatedAt: new Date().toISOString() }, { force: true });
      void recordCaptureDecision(job.id, key, decision).then((res) => {
        if (!res.ok) {
          toast.failure(res);
          void refreshCaptureJob();
          return;
        }
        // No auto-save, even for a one-person capture: the summary after the last card is
        // where suggested reminders and opportunities are chosen, and saving straight from
        // Keep skipped it — the page jumped to "Saved" before the person could look.
        seedCaptureJob(res.job, { force: true });
      });
    },
    [job]
  );

  const applyDecisionsBulk = useCallback(
    (decisionsMap: Record<string, CaptureDecision>) => {
      if (!job) return;
      const people = { ...(job.decisions.people ?? {}), ...decisionsMap };
      const decisions: CaptureDecisions = { ...job.decisions, people };
      seedCaptureJob({ ...job, decisions, status: "reviewing", updatedAt: new Date().toISOString() }, { force: true });
      void recordCaptureDecisionsBulk(job.id, decisionsMap).then((res) => {
        if (!res.ok) {
          toast.failure(res);
          void refreshCaptureJob();
          return;
        }
        seedCaptureJob(res.job, { force: true });
      });
    },
    [job]
  );

  /**
   * Back, on a card or from the summary: the card is pending again, and everything edited
   * on it stays (`clearVerdict`). Removing the entry, as this used to, threw the edits away
   * with the verdict — and the next Keep then saved the AI's original values.
   */
  const reopen = useCallback(
    (key: string) => {
      const card = job?.decisions.people?.[key];
      if (card) applyDecision(key, clearVerdict(card));
    },
    [job, applyDecision]
  );

  /**
   * A card edited but not decided, written to the job so a reload brings the edits back.
   * Quiet on purpose: it is a background save, the deck holds the live copy, and a refusal
   * (the capture was saved or discarded meanwhile) needs no answer.
   */
  const jobId = job?.id;
  const saveDraft = useCallback(
    (key: string, card: CapturePendingCard) => {
      if (jobId) void recordCaptureDecision(jobId, key, card).catch(() => null);
    },
    [jobId]
  );

  const startOver = useCallback(async () => {
    const discarded = job;
    clearCaptureJob();
    setReviewOpened(false);
    setMeetingAnalysis(null);
    messy.reset();
    voice.reset();
    // A capture that was read and is still waiting on you took a parse and your edits to
    // get here, so it leaves with an Undo. Anything else — "Capture more" after a save —
    // has nothing to bring back.
    if (!discarded?.result || !["ready", "reviewing", "failed"].includes(discarded.status)) {
      if (discarded) await discardCaptureJob(discarded.id);
      router.refresh();
      return;
    }
    await runToastAction({
      run: async () => {
        const res = await discardCaptureJob(discarded.id);
        if (!res.ok) throw new UserFacingError(res.error, { ref: res.ref });
      },
      success: "Capture discarded",
      failure: "Couldn’t clear that capture — try again?",
      refresh: () => router.refresh(),
      undo: () => async () => {
        const res = await restoreCaptureJob(discarded.id);
        if (!res.ok) return { restored: false };
        seedCaptureJob(res.job, { force: true });
      },
      undone: "Capture restored",
    });
  }, [job, messy, voice, router]);

  const onMeetingAnalyzed = useCallback(
    (analysis: MeetingAnalysis, sessionId: string) => {
      setMeetingAnalysis(analysis);
      void startExtraction({ text: analysis.corpus, hints: analysis.hints, jobId: null, sourceKind: "meeting", meetingSessionId: sessionId });
    },
    [startExtraction]
  );

  // A meeting the user finished while elsewhere is summarized in the background; this is
  // where it is collected, whenever /meetings next mounts. Only there: Capture claiming it
  // would put the meeting's review on the wrong page.
  const hasPendingMeeting = meetingFlow?.hasPendingAnalysis ?? false;
  const claimMeeting = meetingFlow?.claimAnalysis;
  useEffect(() => {
    if (!meetingsHost || !hasPendingMeeting || !claimMeeting) return;
    const done = claimMeeting();
    if (done) onMeetingAnalyzed(done.analysis, done.sessionId);
  }, [meetingsHost, hasPendingMeeting, claimMeeting, onMeetingAnalyzed]);

  // Once per save made HERE: the effect re-runs on every phase change, and the caller moves
  // on. A job already "saved" when first seen (saved on /capture earlier this session and
  // still in the module-level store) never hands off, or onboarding would skip the step: it
  // is cleared instead, so the step opens on an empty notes box (embedded has no saved screen).
  const handedOffRef = useRef<string | null>(null);
  const seenUnsavedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onSaved || !job) return;
    if (phase !== "saved") {
      seenUnsavedRef.current = job.id;
      return;
    }
    if (handedOffRef.current === job.id) return;
    if (seenUnsavedRef.current !== job.id) {
      clearCaptureJob();
      return;
    }
    handedOffRef.current = job.id;
    clearCaptureJob();
    onSaved();
  }, [onSaved, phase, job]);

  // ── Render ──────────────────────────────────────────────────────────────────────────
  const items = job?.result?.items ?? [];
  const reviewIndex = job ? firstPendingIndex(items, job.decisions) : -1;
  const inputLocked = phase !== "input";
  const failedCard = job?.error && isCard(job.error, job.ref) ? { words: job.error, ref: job.ref } : null;
  const blurb = CAPTURE_MODES.find((m) => m.id === mode)?.blurb;

  const meetingHeader =
    job?.meetingSessionId && meetingAnalysis ? (
      <MeetingHeader job={job} analysis={meetingAnalysis} readOnly={phase === "saving" || phase === "saved"} />
    ) : null;

  return (
    <div className="space-y-6">
      {phase === "input" && quota && !initialContactId && <ContactQuotaNotice used={quota.used} limit={quota.limit} />}

      {phase === "input" && !onSaved && !meetingsHost && (
        <div className="space-y-2">
          <CaptureTabs
            mode={mode}
            onChange={(next) => {
              if (next === "imports") return router.push("/capture?mode=imports");
              setMode(next);
              // So a reload, or Back from a capture, opens the same tab.
              replaceSearchParam("mode", next);
            }}
            disabled={inputLocked}
            showCloud={Boolean(cloudNotes)}
            showImports={showImports}
          />
          {blurb && <p className="text-sm text-muted-foreground">{blurb}</p>}
        </div>
      )}

      {job?.status === "failed" && phase === "input" && (
        // A card is an alert itself. Anything else is only words.
        <div role={failedCard ? undefined : "alert"} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/[0.04] px-3 py-2 text-sm">
          {failedCard ? (
            <InlineError layout="row" className="min-w-0 flex-1 basis-60" problem={failedCard} />
          ) : (
            <span>{job.error ?? "Couldn’t finish that capture"}</span>
          )}
          <div className="flex gap-2">
            {job.result ? (
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => void save(job.id)}>
                Try saving again
              </button>
            ) : canRetry ? (
              <button type="button" className="font-medium text-primary hover:underline" onClick={retryExtraction}>
                Try again
              </button>
            ) : null}
            {/* An extraction failure dismisses like Stop: the job goes, the notes stay. */}
            <button type="button" className="font-medium text-muted-foreground hover:underline" onClick={job.result ? () => void startOver() : stopExtraction}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <AnimatePresence mode="wait" initial={false}>
        {phase === "input" && (
          <motion.div
            key={`input-${mode}`}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12, scale: 0.98 }}
            transition={{ duration: DUR.slow, ease: EASE_HOUSE }}
          >
            {mode === "messy" && (
              <MessyNotesCapture
                ingest={messy}
                extracting={pendingStart}
                preferredContactName={initialContactName}
                panelId={capturePanelId("messy")}
                tabId={captureTabId("messy")}
                draftKey={userId ? captureDraftKey(userId, initialContactId) : null}
                acceptsHandoff={!initialContactId}
                onQueued={refreshQueue}
                drive={drive}
                canUseSync={canUseSync}
                onExtract={() => void startExtraction({ text: messy.notes, hints: messy.hints, jobId: messy.jobId, sourceKind: "messy", mentionPicks: messy.mentionPicks })}
              />
            )}
            {mode === "voice" && (
              <VoiceCapture
                ingest={voice}
                extracting={pendingStart}
                canTranscribe={canTranscribe}
                panelId={capturePanelId("voice")}
                tabId={captureTabId("voice")}
                onExtract={() => void startExtraction({ text: voice.notes, hints: voice.hints, jobId: voice.jobId, sourceKind: "voice" })}
              />
            )}
            {mode === "meeting" && (
              <MeetingCaptureTab
                candidateKey={candidateKey}
                resumable={resumableMeeting}
                noteTool={noteTool}
                hasApiKey={hasApiKey}
                aiReason={aiReason}
                canTranscribe={canTranscribe}
                canUseMeetings={canUseMeetings}
                meetingsDeniedMessage={meetingsDeniedMessage}
                panelId={capturePanelId("meeting")}
                tabId={captureTabId("meeting")}
              />
            )}
            {mode === "library" && (
              <NotesLibraryUpload
                hasApiKey={hasApiKey}
                panelId={capturePanelId("library")}
                tabId={captureTabId("library")}
                onQueued={refreshQueue}
                drive={drive}
                canUseSync={canUseSync}
                showNotion={showNotion}
              />
            )}
            {mode === "cloud" && cloudNotes && (
              <CloudNotesPicker
                state={cloudNotes}
                openReview={openCloudReview}
                panelId={capturePanelId("cloud")}
                tabId={captureTabId("cloud")}
                onQueued={refreshQueue}
              />
            )}
          </motion.div>
        )}

        {phase === "extracting" && (
          <ExtractingStage
            key="extracting"
            phase={foundHold ? "found" : "reading"}
            foundCount={items.length}
            meta={sourceMeta(job, messy.fileName ?? voice.fileName)}
            onStop={stopExtraction}
          />
        )}

        {phase === "resume" && job && (
          <CaptureResumeNotice
            key="resume"
            count={items.length}
            sourceLabel={SOURCE_LABEL[job.sourceKind]}
            onReview={() => setReviewOpened(true)}
            onStartOver={() => void startOver()}
          />
        )}

        {phase === "review" && job && reviewIndex >= 0 && (
          <motion.div key="review" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: DUR.base }} className="space-y-4">
            {meetingHeader}
            {job.result?.skippedNonPeople?.length ? (
              <p className="text-xs text-muted-foreground">
                Skipped {job.result.skippedNonPeople.join(", ")}: {job.result.skippedNonPeople.length === 1 ? "reads" : "read"} as a company or group, not a person.
              </p>
            ) : null}
            <PersonDeck
              items={items}
              decisions={job.decisions}
              index={reviewIndex}
              preferredContactId={initialContactId}
              onDecide={applyDecision}
              onDecideBulk={applyDecisionsBulk}
              onBack={reopen}
              onSaveDraft={saveDraft}
              onStartOver={() => void startOver()}
            />
          </motion.div>
        )}

        {(phase === "summary" || phase === "saving") && job?.result && (
          <SummaryStep
            key={`summary-${job.id}`}
            job={job}
            saving={phase === "saving"}
            headerSlot={meetingHeader}
            onDecide={applyDecision}
            onSave={() => save(job.id)}
            onStartOver={() => void startOver()}
            onBack={() => {
              const last = acceptedPeople(items, job.decisions).at(-1) ?? null;
              const lastKey = last?.item.key ?? items.at(-1)?.key ?? null;
              if (lastKey) reopen(lastKey);
            }}
          />
        )}

        {phase === "saved" && job?.result && !onSaved && (
          <motion.div key="saved" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-4">
            {meetingsHost && job.meetingSessionId && (
              <Link
                href={`/meetings/${job.meetingSessionId}`}
                className="inline-block text-sm font-medium text-primary underline-offset-2 hover:underline"
              >
                Open this meeting →
              </Link>
            )}
            {meetingHeader}
            <CaptureSaved result={job.result} decisions={job.decisions} onCaptureMore={() => void startOver()} />
          </motion.div>
        )}
      </AnimatePresence>

      {(phase === "input" || phase === "resume") && history}
      {phase !== "review" && !onSaved && !meetingsHost && <IgnoredPeopleSection initialCount={ignoredCount} />}
    </div>
  );
}

function tabForSource(kind: CaptureJobSource): CaptureMode {
  return kind === "voice" ? "voice" : kind === "meeting" ? "meeting" : "messy";
}

function sourceMeta(job: CaptureJobView | null, fileName: string | null): string | null {
  if (fileName) return fileName;
  if (!job) return null;
  if (job.sourceKind === "meeting") return "the meeting";
  if (job.blocks.length) return job.sources.join(", ") || `${job.blocks.length} ${job.blocks.length === 1 ? "block" : "blocks"}`;
  return null;
}

/** The summary owns the reminder ticks locally and writes them to the job as they change. */
function SummaryStep({
  job,
  saving,
  headerSlot,
  onDecide,
  onSave,
  onStartOver,
  onBack,
}: {
  job: CaptureJobView;
  saving: boolean;
  headerSlot: React.ReactNode;
  onDecide: (key: string, decision: CaptureDecision) => void;
  onSave: () => Promise<void>;
  onStartOver: () => void;
  onBack: () => void;
}) {
  const result = job.result!;
  const [suggestions, setSuggestions] = useState<SuggestionReviewItem[]>(() => suggestionsFromChoices(result, job.decisions.reminders));
  // The opportunity ticks are held as CHOICES rather than as rows, because the rows are
  // derived from whoever is still accepted — see `opportunityRows`. Keeping rows here would
  // mean re-deriving them every time a card was set aside.
  const [opportunityChoices, setOpportunityChoices] = useState(() => job.decisions.opportunities);
  const timer = useRef<number | null>(null);
  const opportunityTimer = useRef<number | null>(null);
  // "Saving…" from the click until the action replies; by then a successful save has
  // already moved the job to "saving" (save() seeds it before returning).
  const [pressed, setPressed] = useState(false);
  const busy = saving || pressed;

  function change(next: SuggestionReviewItem[]) {
    setSuggestions(next);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void recordCaptureChoices(job.id, { reminders: choicesFromSuggestions(next, result.suggestedReminders) }).then((res) => {
        if (res.ok) seedCaptureJob(res.job, { force: true });
      });
    }, 400);
  }

  function changeOpportunities(next: OpportunityReviewItem[]) {
    const choices = choicesFromOpportunities(next, result.items, opportunityChoices);
    setOpportunityChoices(choices);
    if (opportunityTimer.current) window.clearTimeout(opportunityTimer.current);
    opportunityTimer.current = window.setTimeout(() => {
      void recordCaptureChoices(job.id, { opportunities: choices }).then((res) => {
        if (res.ok) seedCaptureJob(res.job, { force: true });
      });
    }, 400);
  }

  /**
   * Save flushes both debounces first.
   *
   * Without this, ticking a box and hitting Save inside 400ms saves the state from before
   * the tick — the write the runner reads is the one in the database, not the one on screen.
   */
  async function saveNow() {
    setPressed(true);
    try {
      const pending: Parameters<typeof recordCaptureChoices>[1] = {};
      if (timer.current) {
        window.clearTimeout(timer.current);
        timer.current = null;
        pending.reminders = choicesFromSuggestions(suggestions, result.suggestedReminders);
      }
      if (opportunityTimer.current) {
        window.clearTimeout(opportunityTimer.current);
        opportunityTimer.current = null;
        pending.opportunities = opportunityChoices;
      }
      if (Object.keys(pending).length) {
        const res = await recordCaptureChoices(job.id, pending);
        if (res.ok) seedCaptureJob(res.job, { force: true });
      }
      await onSave();
    } finally {
      setPressed(false);
    }
  }

  const meetingExtraCount = job.decisions.meeting?.extraReminderKeys.length ?? 0;
  return (
    <CaptureSummary
      result={result}
      decisions={job.decisions}
      suggestions={suggestions}
      onSuggestionsChange={change}
      opportunityChoices={opportunityChoices}
      onOpportunitiesChange={changeOpportunities}
      onDecide={onDecide}
      onSave={() => void saveNow()}
      onStartOver={onStartOver}
      onBack={onBack}
      saving={busy}
      error={job.status === "failed" && job.error ? { words: job.error, ref: job.ref } : null}
      headerSlot={headerSlot}
      hasMeeting={Boolean(job.meetingSessionId)}
      meetingExtraCount={meetingExtraCount}
    />
  );
}

/** The meeting's digest above the cards and the summary, with its tickable items. */
function MeetingHeader({ job, analysis, readOnly }: { job: CaptureJobView; analysis: MeetingAnalysis; readOnly: boolean }) {
  const extras = useMemo(() => meetingExtrasFromDigest(analysis.digest), [analysis]);
  const chosen = job.decisions.meeting;
  const items: SelectableMeetingItem[] = useMemo(
    () =>
      extras.map((e) => ({
        key: e.key,
        kind: e.kind,
        text: e.title,
        owner: e.ownerName ?? (e.kind === "action" && e.checkedByDefault ? "me" : null),
        sourceExcerpt: e.sourceExcerpt,
        checked: chosen ? chosen.extraReminderKeys.includes(e.key) : e.checkedByDefault,
        title: chosen?.titles?.[e.key] ?? e.title,
      })),
    [extras, chosen]
  );
  const timer = useRef<number | null>(null);
  function onItemsChange(next: SelectableMeetingItem[]) {
    const meeting = {
      extraReminderKeys: next.filter((i) => i.checked && i.title.trim()).map((i) => i.key),
      titles: Object.fromEntries(next.filter((i) => i.title.trim() && i.title !== i.text).map((i) => [i.key, i.title])),
    };
    seedCaptureJob({ ...job, decisions: { ...job.decisions, meeting }, updatedAt: new Date().toISOString() }, { force: true });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void recordCaptureChoices(job.id, { meeting }).then((res) => {
        if (res.ok) seedCaptureJob(res.job, { force: true });
      });
    }, 400);
  }
  return (
    <div className="space-y-2">
      <MeetingSummaryCard
        meeting={{
          title: analysis.digest.title || "Meeting",
          summary: analysis.digest.summary,
          keyPoints: analysis.digest.keyPoints,
          decisions: analysis.digest.decisions,
          actionItems: analysis.digest.actionItems,
          blockers: analysis.digest.blockers,
          openQuestions: analysis.digest.openQuestions,
          durationMs: analysis.durationMs,
          startedAtIso: analysis.startedAtIso,
        }}
        items={readOnly ? undefined : items}
        onItemsChange={readOnly ? undefined : onItemsChange}
        sessionId={job.meetingSessionId ?? undefined}
      />
      {analysis.missingSeqs.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-warning">
          {analysis.missingSeqs.length} minute{analysis.missingSeqs.length === 1 ? "" : "s"} of this meeting never reached Orbit, so they are not in the summary.
        </p>
      )}
    </div>
  );
}
