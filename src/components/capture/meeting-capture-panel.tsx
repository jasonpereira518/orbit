"use client";

/**
 * Meeting capture: keep recording a Zoom or Google Meet call while you work anywhere in
 * Orbit, and when you say the meeting is over, Orbit has the transcript, a summary, and the
 * people, reminders, action items, blockers and open questions — landing in the same
 * review-and-save flow as every other capture.
 *
 * This is only a VIEW, hosted on /meetings. The recorder, the live socket, the upload queue
 * and the transcript live in `MeetingSessionProvider` (`meeting-session.tsx`), above the
 * page, so they survive leaving /meetings; the bottom-right `MeetingWidget` shows the same state on every other
 * page. See that file for the phases and for why nothing extracts until Finish is confirmed.
 */

import { OrbitLoader } from "@/components/brand/orbit-loader";
import { formatDayTime } from "@/lib/dates";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { speakerDisplayNames } from "@/lib/speaker-display";
import { groupSegmentsIntoParagraphs } from "@/lib/transcript-paragraphs";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion, useTransform, type MotionValue } from "motion/react";
import { AudioLines, CalendarClock, Headphones, Loader2, Mic, MicOff, MonitorUp, Pause, Play, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ResumableMeeting } from "@/lib/meeting-sessions";
import { formatMeetingDuration } from "@/lib/format-meeting-duration";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { GranolaMark } from "@/components/settings/provider-marks";
import { startGranolaWatch } from "@/lib/granola-watch";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatElapsed } from "@/lib/voice-recording";
import { MAX_MEETING_MS } from "@/lib/meeting-chunking";
import { MeetingUploadQueue, type ChunkUploadStatus } from "@/lib/meeting-upload-queue";
import type { MeetingRecorderErrorCode, MeetingSurface } from "@/lib/use-meeting-recorder";
import {
  useMeetingFlow,
  useMeetingSession,
  type MeetingFlow,
  type MeetingSession,
  type SegmentView,
} from "@/components/capture/meeting-session";
import { MeetingCalendarSuggestions } from "@/components/capture/meeting-calendar-suggestions";
import { MeetingSaveStatus } from "@/components/capture/meeting-save-status";
import { SideNotes } from "@/components/capture/meeting-side-notes";
import { SpeakerVoices } from "@/components/meetings/speaker-voices";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/use-now";
import { AiKeyNotice } from "@/components/ai-key-notice";
import type { AiAccessDenial } from "@/lib/managed-ai-policy";

const ERROR_COPY: Record<MeetingRecorderErrorCode, { title: string; detail: string }> = {
  cancelled: {
    title: "Nothing was shared",
    detail: "The share picker was closed. Start again and pick your call's tab or screen.",
  },
  "no-audio": {
    title: "That share had no sound",
    detail:
      "Orbit got the picture but not the audio. Start again and turn on “Also share tab audio” (for a Meet tab) or “Also share system audio” (for the Zoom app, via Entire screen).",
  },
  "insecure-context": {
    title: "Recording needs a secure connection",
    detail: "Browsers only allow screen and audio capture over HTTPS or on localhost.",
  },
  unsupported: {
    title: "This browser can't record a call",
    detail: "Meeting capture needs Chrome, Edge, Arc or Brave on a computer.",
  },
  unknown: {
    title: "Recording didn't start",
    detail: "Something went wrong starting the capture. Try once more.",
  },
};

/** A mic-only start that never got the mic: there was no share picker to close. */
const MIC_CANCELLED = {
  title: "Orbit can't use your microphone",
  detail: "Microphone access was blocked or the prompt was closed. Allow it from the address bar, then start again.",
};

const SURFACE_LABEL: Record<Exclude<MeetingSurface, null>, string> = {
  browser: "Listening to a browser tab",
  window: "Listening to a window",
  monitor: "Listening to your computer",
  mic: "Listening through your microphone",
};

type PanelProps = {
  candidateKey?: string | null;
  resumable: ResumableMeeting | null;
  /** AI will run for the analysis — the user's own key, or Orbit's on Lifetime. */
  hasApiKey: boolean;
  /** The AI gate's reason when `hasApiKey` is false — which notice to show. */
  aiReason?: AiAccessDenial | null;
  /** An OpenAI or Gemini key, for transcription. Anthropic cannot transcribe. */
  canTranscribe: boolean;
  /**
   * Desktop Chromium. Without it a meeting can still be summarized — the banner works
   * anywhere — but not recorded.
   */
  captureSupported: boolean;
  /**
   * Any secure browser with a microphone — phones and Safari included. When call audio
   * can't be shared, the meeting is recorded through the mic instead (on speaker, or in
   * the room).
   */
  micSupported?: boolean;
  /** A connected note-taking app that can start a meeting (Granola): "Start in …" beside the record buttons. */
  noteTool?: NoteTool | null;
};

/** `href` is the app's start link, or its settings page when it needs signing in again. */
export type NoteTool = { id: string; label: string; href: string; needsReauth: boolean };

export function MeetingCapturePanel(props: PanelProps) {
  const session = useMeetingSession();
  const flow = useMeetingFlow();
  if (!session || !flow) return null;
  return <PanelBody {...props} session={session} flow={flow} />;
}

function PanelBody({
  session: s,
  flow,
  candidateKey,
  resumable: resumableProp,
  hasApiKey,
  aiReason = null,
  canTranscribe,
  captureSupported,
  micSupported = false,
  noteTool = null,
}: PanelProps & { session: MeetingSession; flow: MeetingFlow }) {
  const { recorder } = s;
  // Who the voices are, as the transcript shows them; the people listed are offered as names.
  const voiceNames = useMemo(() => speakerDisplayNames(s.segments), [s.segments]);
  const people = useMemo(() => s.attendeesText.split(/[,;\n]/).map((p) => p.trim()).filter(Boolean), [s.attendeesText]);
  // The calendar says the meeting is over and the call has gone quiet: offer to wrap up.
  const now = useNow(30_000, Boolean(s.calendarEndIso));
  const callSoundsOver =
    recorder.callQuiet && s.calendarEndIso !== null && now !== null && now > Date.parse(s.calendarEndIso);

  // While this is on screen the widget would only repeat it.
  const { registerInlineView } = flow;
  useEffect(() => registerInlineView(), [registerInlineView]);

  const [resumable, setResumable] = useState<ResumableMeeting | null>(resumableProp);
  const [discardId, setDiscardId] = useState<string | null>(null);
  // A fresh server answer (after `router.refresh()`) replaces the local one. Adjusted
  // during render, React's pattern for state derived from a changing prop.
  const [resumableSource, setResumableSource] = useState(resumableProp);
  if (resumableSource !== resumableProp) {
    setResumableSource(resumableProp);
    setResumable(resumableProp);
  }
  const [outboxPeek, setOutboxPeek] = useState<{ id: string; count: number; maxSeq: number; maxEndMs: number } | null>(null);

  // Where a resumed recording picks up: after whatever the server has AND whatever an
  // earlier tab left unsent. Worked out ahead of time, because the click that resumes has
  // to reach `getDisplayMedia` without awaiting anything first.
  useEffect(() => {
    if (!resumable) return;
    let cancelled = false;
    void MeetingUploadQueue.peek(resumable.id).then((peek) => {
      if (!cancelled) setOutboxPeek({ id: resumable.id, ...peek });
    });
    return () => {
      cancelled = true;
    };
  }, [resumable]);
  const resumePoint =
    resumable && outboxPeek?.id === resumable.id
      ? {
          startSeq: Math.max(resumable.lastSeq, outboxPeek.maxSeq) + 1,
          offsetMs: Math.max(resumable.durationMs, outboxPeek.maxEndMs),
          unsent: outboxPeek.count,
        }
      : null;

  const blocked = !canTranscribe || !hasApiKey;
  const canRecord = captureSupported || micSupported;
  const source = captureSupported ? "display" : "mic";
  // Known from the click on (the recorder sets it before asking), and kept through a pause.
  const micMode = recorder.surface === "mic";

  const errorCopy =
    recorder.state === "error" && recorder.error
      ? micMode && recorder.error === "cancelled"
        ? MIC_CANCELLED
        : ERROR_COPY[recorder.error]
      : null;
  const errorNotice = errorCopy ? (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/[0.04] p-3"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{errorCopy.title}</p>
        <p className="text-xs text-muted-foreground">{errorCopy.detail}</p>
      </div>
    </div>
  ) : null;

  // Every phase below has a Discard button, so every phase renders this.
  const discardConfirm = (
    <ConfirmDialog
      open={discardId !== null}
      onOpenChange={(open) => {
        if (!open) setDiscardId(null);
      }}
      title="Discard this meeting?"
      description="Its transcript is deleted and can’t be recovered."
      confirmLabel="Discard meeting"
      destructive
      onConfirm={() => discardId && void s.discard(discardId).then((ok) => ok && setResumable(null))}
    />
  );

  // ── Finishing / analyzing ──────────────────────────────────────────────────────────
  if (s.phase === "finishing" || s.phase === "analyzing" || s.phase === "pausing") {
    return (
      // `recorder-swap`: on Stop, the live bar settles into this card rather than being swapped out.
      <div className="recorder-swap space-y-4 panel p-6">
        {s.analysisError ? (
          <div role="alert" className="space-y-3">
            <p className="flex items-center gap-2 font-medium text-foreground">
              <TriangleAlert className="size-4 text-destructive" /> Couldn&apos;t summarize the meeting
            </p>
            <p className="text-sm text-muted-foreground">{s.analysisError}</p>
            <p className="text-sm text-muted-foreground">The transcript is saved — nothing is lost.</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => s.summarize(true)}>Try again</Button>
              <Button
                variant="ghost"
                onClick={() => s.sessionId && setDiscardId(s.sessionId)}
              >
                Discard meeting
              </Button>
            </div>
          </div>
        ) : s.drainStuck ? (
          <div role="alert" className="space-y-3">
            <p className="font-medium text-foreground">
              {s.drainStuck.backlog} part{s.drainStuck.backlog === 1 ? "" : "s"} of the meeting{" "}
              {s.drainStuck.backlog === 1 ? "hasn" : "haven"}&apos;t uploaded yet
            </p>
            {s.fatal ? (
              // Refused, not slow: waiting changes nothing, and the reason says what would.
              <>
                <p className="text-sm text-foreground">{s.fatal}</p>
                <p className="text-sm text-muted-foreground">
                  Nothing is lost: what’s left is saved in this browser. You can retry, or summarize what has arrived so far.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                They are saved in this browser and will keep trying. You can wait, or summarize what has
                arrived so far.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={s.retryUpload}>
                Retry upload
              </Button>
              <Button onClick={() => s.summarize()}>Summarize anyway</Button>
            </div>
          </div>
        ) : (
          <OrbitLoader
            label={
              s.phase === "pausing"
                ? "Saving where you left off…"
                : s.phase === "finishing"
                  ? s.pendingCount > 0
                    ? `Finishing the transcript — ${s.pendingCount} part${s.pendingCount === 1 ? "" : "s"} left…`
                    : "Finishing the transcript…"
                  : "Summarizing the meeting and pulling out people, next steps, blockers and questions…"
            }
          />
        )}
        {discardConfirm}
      </div>
    );
  }

  // ── Asking for the share (a new meeting, or a resume) ─────────────────────────────
  if (recorder.state === "requesting") {
    return (
      <div className="space-y-4 panel p-6">
        <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
          <Loader2 className="size-4 animate-spin" />{" "}
          {micMode
            ? "Allow Orbit to use your microphone…"
            : <>Pick your call&apos;s tab or screen, and turn on its audio…</>}
        </p>
      </div>
    );
  }

  // ── Live ───────────────────────────────────────────────────────────────────────────
  if (s.phase === "live") {
    const nearCap = MAX_MEETING_MS - s.totalMs < 5 * 60_000;
    return (
      // The start button gives way to this bar, and the red dot pops in before it pulses.
      <div className="recorder-swap space-y-4 panel p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="flex items-center gap-2 font-medium text-foreground">
              <span className="recorder-dot relative flex size-2.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500 opacity-60 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2.5 rounded-full bg-red-500" />
              </span>
              Recording
              <span
                className={cn(
                  "font-mono text-sm tabular-nums",
                  nearCap ? "text-amber-600 dark:text-warning" : "text-muted-foreground"
                )}
              >
                {formatElapsed(s.totalMs)}
              </span>
            </p>
            <p className="text-xs text-muted-foreground">
              {recorder.surface ? SURFACE_LABEL[recorder.surface] : "Listening"}
              {" · "}
              {recorder.surface === "mic"
                ? "Keep Orbit in front — some browsers stop the microphone in the background."
                : "Switch to your call, or to any other page — it keeps recording."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={!s.sessionId || s.busyAction !== null}
              onClick={() => s.sessionId && setDiscardId(s.sessionId)}
            >
              Discard
            </Button>
            <Button variant="outline" onClick={() => s.pause()} className="gap-2">
              <Pause className="size-3.5 fill-current" /> Pause
            </Button>
            <FinishButton onConfirm={s.finish} />
          </div>
        </div>

        {micMode ? (
          <Meter label="Your microphone" icon={Mic} level={recorder.micLevel} />
        ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          <Meter label="Call audio" icon={AudioLines} level={recorder.callLevel} />
          <div className="flex items-stretch gap-2">
            <div className="min-w-0 flex-1">
              <Meter
                label={!recorder.micActive ? "Microphone off" : recorder.micMuted ? "Microphone muted" : "Your microphone"}
                icon={recorder.micMuted ? MicOff : Mic}
                level={recorder.micLevel}
                muted={!recorder.micActive || recorder.micMuted}
              />
            </div>
            {recorder.micActive && recorder.surface !== "mic" && (
              <Button
                type="button"
                variant={recorder.micMuted ? "default" : "outline"}
                size="icon"
                className="h-auto shrink-0"
                aria-pressed={recorder.micMuted}
                aria-label={recorder.micMuted ? "Unmute microphone" : "Mute microphone"}
                title={recorder.micMuted ? "Unmute microphone" : "Mute microphone"}
                onClick={() => recorder.setMicMuted(!recorder.micMuted)}
              >
                {recorder.micMuted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
              </Button>
            )}
          </div>
        </div>
        )}
        {recorder.micMuted && (
          <p className="text-xs text-muted-foreground" role="status">
            Your microphone is muted — the call is still being recorded, but nothing you say is.
          </p>
        )}

        {s.micLost && s.includeMic && (
          <p className="text-xs text-muted-foreground">
            Your microphone isn&apos;t available, so only the other side of the call is being
            transcribed.
          </p>
        )}
        {s.quotaWarnMinutes !== null && (
          <p className="rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-foreground">
            About {s.quotaWarnMinutes} minute{s.quotaWarnMinutes === 1 ? "" : "s"} of meeting
            transcription left this month — it comes back on {s.quotaResetLabel}.
          </p>
        )}
        {s.liveStatus === "reconnecting" && (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            Live transcription dropped out — reconnecting. Nothing is being lost: this stretch is
            uploading the slower way.
          </p>
        )}
        {s.heardNothing && micMode && (
          <p className="rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-foreground">
            Orbit hasn&apos;t heard anything yet. Check that the right microphone is allowed for this
            site, and that a call is on speaker, not headphones.
          </p>
        )}
        {s.heardNothing && !micMode && (
          <p className="rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-foreground">
            Orbit hasn&apos;t heard anything yet. If the call is in progress, the shared tab or screen
            may not be the one playing it.{" "}
            <button
              type="button"
              onClick={() => s.pause({ release: true })}
              className="font-medium underline underline-offset-2"
            >
              Choose a different tab
            </button>
          </p>
        )}
        {callSoundsOver && !s.heardNothing && (
          <p
            role="status"
            className="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground"
          >
            The meeting has ended on your calendar and the call has gone quiet.{" "}
            <button type="button" onClick={s.finish} className="font-medium underline underline-offset-2">
              Finish and summarize
            </button>
          </p>
        )}
        {recorder.callQuiet && !callSoundsOver && !s.heardNothing && (
          <p
            role="status"
            className="rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-xs text-foreground"
          >
            No call audio for a minute. Is the right tab shared?{" "}
            <button
              type="button"
              onClick={() => s.pause({ release: true })}
              className="font-medium underline underline-offset-2"
            >
              Choose a different tab
            </button>
          </p>
        )}

        {s.calendarAgenda && (
          <div className="rounded-xl border border-primary/25 bg-primary/[0.03] p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <CalendarClock className="size-3.5 text-primary" />
              Calendar Agenda
            </p>
            <p className="mt-1 whitespace-pre-line text-muted-foreground leading-relaxed">
              {s.calendarAgenda}
            </p>
          </div>
        )}

        <SideNotes value={s.sideNotes} onChange={s.setSideNotes} />

        {s.fatal && <FatalNotice message={s.fatal} />}

        <SpeakerVoices names={voiceNames} people={people} onRename={s.relabelSpeaker} />
        <TranscriptDisclosure count={s.segments.length} failed={s.failedCount}>
          {s.segments.length > 0 || s.liveInterim ? (
            <TranscriptList
              segments={s.segments}
              interim={s.liveInterim}
              boundaries={s.reconnectSeqs}
              onRetry={s.failedCount ? s.retryFailedParts : undefined}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {s.liveStatus === "live" || s.liveStatus === "connecting"
                ? "The transcript appears here a second or two behind the conversation."
                : "The transcript appears here about a minute behind the conversation."}
            </p>
          )}
        </TranscriptDisclosure>
        {discardConfirm}
      </div>
    );
  }

  // ── Paused ─────────────────────────────────────────────────────────────────────────
  if (s.phase === "paused") {
    return (
      <div className="space-y-4 panel p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="flex items-center gap-2 font-medium text-foreground">
              <span className="size-2.5 rounded-full bg-amber-500" />
              Paused
              <span className="font-mono text-sm tabular-nums text-muted-foreground">{formatElapsed(s.totalMs)}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {micMode
                ? s.shareKept
                  ? "Nothing is being recorded, but your browser still shows the microphone is on. Resume picks up right where you left off."
                  : "Nothing is being recorded. Resume asks for the microphone again and carries on in the same transcript."
                : s.shareKept
                  ? "Nothing is being recorded, but Chrome still shows you're sharing and your mic is on. Resume picks up right where you left off."
                  : "Nothing is being recorded. Resume asks you to pick the tab again and carries on in the same transcript."}{" "}
              Orbit won&apos;t summarize the meeting until you finish it.
            </p>
            <MeetingSaveStatus pending={s.pendingCount} failed={s.failedCount} onRetry={s.retryFailedParts} className="pt-0.5" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={!s.sessionId || s.busyAction !== null}
              onClick={() => s.sessionId && setDiscardId(s.sessionId)}
            >
              Discard
            </Button>
            {s.shareKept && (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                disabled={s.busyAction !== null}
                onClick={() => s.pause({ release: true })}
              >
                {micMode ? "Turn off microphone" : "Stop sharing"}
              </Button>
            )}
            <Button
              variant="outline"
              className="gap-2"
              disabled={blocked || !s.ready || s.atCap || !canRecord || s.busyAction !== null}
              onClick={s.resume}
            >
              <Play className="size-3.5 fill-current" /> Resume recording
            </Button>
            <FinishButton onConfirm={s.finish} disabled={s.busyAction !== null} />
          </div>
        </div>
        {s.atCap && (
          <p className="text-xs text-muted-foreground">
            This meeting reached {formatMeetingDuration(MAX_MEETING_MS)}, the longest Orbit records. Finish it
            to summarize.
          </p>
        )}
        {errorNotice}
        {s.fatal && <FatalNotice message={s.fatal} />}
        {s.calendarAgenda && (
          <div className="rounded-xl border border-primary/25 bg-primary/[0.03] p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <CalendarClock className="size-3.5 text-primary" />
              Calendar Agenda
            </p>
            <p className="mt-1 whitespace-pre-line text-muted-foreground leading-relaxed">
              {s.calendarAgenda}
            </p>
          </div>
        )}

        <SideNotes value={s.sideNotes} onChange={s.setSideNotes} />
        <SpeakerVoices
          names={voiceNames}
          people={people}
          onRename={s.relabelSpeaker}
          hint="Name the voices before you finish and the summary uses the names."
        />
        {s.segments.length > 0 && (
          <TranscriptDisclosure count={s.segments.length} failed={s.failedCount}>
            <TranscriptList
              segments={s.segments}
              boundaries={s.reconnectSeqs}
              onRetry={s.failedCount ? s.retryFailedParts : undefined}
            />
          </TranscriptDisclosure>
        )}
        {discardConfirm}
      </div>
    );
  }

  // ── Setup ──────────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {resumable && (
        <div className="space-y-3 rounded-2xl border border-primary/30 bg-primary/[0.04] p-4">
          <div>
            <p className="font-medium text-foreground">
              Unfinished meeting{resumable.title ? `: “${resumable.title}”` : ""}
            </p>
            <p className="text-sm text-muted-foreground">
              {formatMeetingDuration(resumable.durationMs)} recorded ·{" "}
              {formatDayTime(resumable.startedAtIso)}
              {resumePoint && resumePoint.unsent > 0
                ? ` · ${resumePoint.unsent} part${resumePoint.unsent === 1 ? "" : "s"} still to upload`
                : ""}
            </p>
            {resumable.status === "recording" && (
              <p className="mt-1 text-xs text-muted-foreground">
                If it&apos;s still recording in another tab, stop it there instead.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={s.busyAction !== null || blocked}
              onClick={() => void s.adoptForAnalysis(resumable)}
            >
              {s.busyAction === "analyze" ? <Loader2 className="size-4 animate-spin" /> : null}
              Summarize it now
            </Button>
            <Button
              variant="outline"
              disabled={s.busyAction !== null || blocked || !s.ready || !resumePoint || !canRecord}
              onClick={() =>
                resumePoint &&
                s.startRecording(
                  {
                    id: resumable.id,
                    startSeq: resumePoint.startSeq,
                    offsetMs: resumePoint.offsetMs,
                    reload: true,
                    speakerOffset: resumable.speakerOffset,
                  },
                  resumable.micOnly ? "mic" : source
                )
              }
            >
              Continue recording
            </Button>
            <Button
              variant="ghost"
              className="text-muted-foreground"
              disabled={s.busyAction !== null}
              onClick={() => setDiscardId(resumable.id)}
            >
              Discard
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-5 panel p-6">
        <h2 className="font-medium text-ink">Record a meeting</h2>
        {!captureSupported && micSupported && (
          <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-3 text-sm">
            <p className="font-medium text-foreground">This browser can&apos;t hear the call itself</p>
            <p className="mt-1 text-muted-foreground">
              Safari and phones can&apos;t share a call&apos;s audio, so Orbit will listen through your
              microphone instead. Put the call on speaker, keep this page open and in front, and let
              everyone know you&apos;re taking notes.
            </p>
          </div>
        )}
        {!captureSupported && !micSupported && (
          <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-3 text-sm">
            <p className="font-medium text-foreground">{ERROR_COPY.unsupported.title}</p>
            <p className="mt-1 text-muted-foreground">
              {ERROR_COPY.unsupported.detail} Browsers only share a call&apos;s audio from a desktop.
            </p>
          </div>
        )}
        {blocked &&
          (!hasApiKey ? (
            // The gate's verdict first: no key, allowance spent, payment still clearing.
            <AiKeyNotice feature="meeting" reason={aiReason} />
          ) : (
            <div className="rounded-xl border border-warning-border bg-warning-surface px-3 py-3 text-sm">
              <p className="font-medium text-foreground">Add a key that can transcribe audio</p>
              <p className="mt-1 text-muted-foreground">
                Meeting capture transcribes with OpenAI or Gemini — Anthropic can&apos;t hear
                audio. Add one in{" "}
                <Link href="/settings" className="font-medium text-primary underline-offset-2 hover:underline">
                  Settings
                </Link>
                .
              </p>
            </div>
          ))}

        {canRecord && (
          <MeetingCalendarSuggestions
            initialEventKey={candidateKey}
            onUse={s.applyCalendarMeeting}
            onStart={(meeting) => {
              s.applyCalendarMeeting(meeting);
              s.startRecording(null, source);
            }}
          />
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="meeting-title">Meeting (optional)</Label>
            <Input
              id="meeting-title"
              placeholder="Weekly sync with Acme"
              value={s.title}
              maxLength={200}
              onChange={(e) => s.setTitle(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="meeting-attendees">Who&apos;s on the call (optional)</Label>
            <Input
              id="meeting-attendees"
              placeholder="Priya Raman, Marcus Lee"
              value={s.attendeesText}
              onChange={(e) => s.setAttendeesText(e.target.value)}
            />
          </div>
        </div>

        {captureSupported && (
        <details className="group rounded-xl bg-muted/40 text-sm">
          <summary className="cursor-pointer select-none rounded-xl px-4 py-3 font-medium text-foreground marker:text-muted-foreground">
            How to share your call &amp; options
          </summary>
          <div className="space-y-4 px-4 pb-4">
        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox className="mt-0.5" checked={s.includeMic} onCheckedChange={(v) => s.setIncludeMic(Boolean(v))} />
          <span>
            <span className="font-medium text-foreground">Include my microphone</span>
            <span className="block text-xs text-muted-foreground">
              The call&apos;s audio is only the other people — your own voice comes from the mic. Use
              headphones so the call isn&apos;t picked up twice.
            </span>
          </span>
        </label>
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 font-medium text-foreground">
              <MonitorUp className="size-4 text-muted-foreground" /> Google Meet in a tab
            </p>
            <p className="text-muted-foreground">
              Choose the <strong>Chrome tab</strong> with your call and turn on{" "}
              <strong>Also share tab audio</strong>.
            </p>
          </div>
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 font-medium text-foreground">
              <Headphones className="size-4 text-muted-foreground" /> Zoom or Teams app
            </p>
            <p className="text-muted-foreground">
              Choose <strong>Entire screen</strong> and turn on <strong>Also share system audio</strong>.
              On a Mac this needs Chrome 141+ and macOS 14.2+.
            </p>
          </div>
        </div>
          </div>
        </details>
        )}

        {errorNotice}
        {s.fatal && <FatalNotice message={s.fatal} />}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          {captureSupported && (
            <Button
              size="lg"
              className="gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={blocked || !s.ready || s.busyAction !== null}
              {...tourAnchor("meetings.record")}
              onClick={() => s.startRecording(null, "display")}
            >
              <AudioLines className="size-4" /> Start listening
            </Button>
          )}
          {captureSupported && micSupported && (
            <Button
              size="lg"
              variant="outline"
              className="gap-2"
              disabled={blocked || !s.ready || s.busyAction !== null}
              onClick={() => s.startRecording(null, "mic")}
            >
              <Mic className="size-4" /> Just my microphone
            </Button>
          )}
          {!captureSupported && (
            <Button
              size="lg"
              className="gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={blocked || !s.ready || s.busyAction !== null || !micSupported}
              {...tourAnchor("meetings.record")}
              onClick={() => s.startRecording(null, "mic")}
            >
              <Mic className="size-4" /> Record with my microphone
            </Button>
          )}
          {noteTool && (
            // A plain link: the app opens it. Desktop only — the start link is documented for desktop apps.
            <a
              href={noteTool.href}
              onClick={noteTool.needsReauth ? undefined : startGranolaWatch}
              className={cn(buttonVariants({ variant: "outline", size: "lg" }), "hidden gap-2 md:inline-flex")}
            >
              {noteTool.id === "granola" && <GranolaMark className="size-4" />}
              {noteTool.needsReauth ? `Reconnect ${noteTool.label}` : `Start in ${noteTool.label}`}
            </a>
          )}
          <p className="text-xs text-muted-foreground">
            Let everyone know you&apos;re taking notes — some places require consent. Orbit keeps the
            transcript, never the audio.
          </p>
        </div>
      </div>
      {discardConfirm}
    </div>
  );
}

/**
 * Finishing is the one irreversible step — it is what makes Orbit summarize the meeting and
 * pull people and follow-ups out of it — so it asks first, in place, rather than on a click.
 */
function FinishButton({ onConfirm, disabled = false }: { onConfirm: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button disabled={disabled} onClick={() => setAsking(true)}>
        Finish meeting
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm finishing the meeting">
      <span className="text-sm text-foreground">Is the meeting over?</span>
      <Button
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes, summarize it
      </Button>
      <Button variant="ghost" onClick={() => setAsking(false)}>
        Not yet
      </Button>
    </div>
  );
}

/**
 * Memoised, with an icon COMPONENT rather than an element, so it renders only when its label
 * or muted state changes — not on every engine render (each interim transcript). That is a
 * memory fix, not a speed one: `useTransform` re-subscribes on every render, and motion's
 * unsubscribe queues a `frame.read` job holding that render's closures. In a background tab
 * no frame runs, so those jobs piled up for as long as the meeting stayed hidden (~0.5 MB a
 * minute, measured with `scripts/bench/meeting-recorder.mjs --heap-diff`).
 */
const Meter = memo(function Meter({
  label,
  icon: Icon,
  level,
  muted = false,
}: {
  label: string;
  icon: LucideIcon;
  level: MotionValue<number>;
  muted?: boolean;
}) {
  const scaleX = useTransform(level, [0, 1], [0.02, 1]);
  return (
    <div className={cn("flex items-center gap-2 rounded-xl border border-border/60 px-3 py-2", muted && "opacity-50")}>
      <span className="text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="w-28 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        <motion.div className="h-full origin-left rounded-full bg-primary" style={{ scaleX }} />
      </div>
    </div>
  );
});

function FatalNotice({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/[0.04] p-3">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <p className="text-sm text-foreground">{message}</p>
    </div>
  );
}

/**
 * The transcript, folded away so the notes box is what a live meeting shows. Native
 * `<details>`; it opens on its own when a part failed, since Retry lives inside.
 */
function TranscriptDisclosure({ count, failed, children }: { count: number; failed: number; children: React.ReactNode }) {
  return (
    <details open={failed > 0 || undefined} className="rounded-xl border border-border/60">
      <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-ink marker:text-muted-foreground">
        Transcript{count > 0 ? ` · ${count} part${count === 1 ? "" : "s"}` : ""}
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}

const STATUS_COPY: Record<ChunkUploadStatus, string> = {
  queued: "Waiting to upload…",
  uploading: "Transcribing…",
  retrying: "Retrying…",
  done: "",
  failed: "Couldn't upload this part",
};


function TranscriptList({
  segments,
  interim = "",
  boundaries,
  onRetry,
}: {
  segments: SegmentView[];
  /** The sentence being spoken right now, greyed until Deepgram settles on it. */
  interim?: string;
  /** Seqs where a new live connection began — Deepgram renumbers speakers across one. */
  boundaries?: number[];
  onRetry?: () => void;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const last = segments[segments.length - 1];
  const boundarySet = useMemo(() => new Set(boundaries ?? []), [boundaries]);
  // Follow the newest line, the way a live caption would — but only nudge the list's own
  // scroll, never the page, so reading back through it is not yanked away.
  useEffect(() => {
    const el = endRef.current?.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last?.seq, last?.text, interim]);

  return (
    <div className="space-y-2">
      {onRetry && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Retry failed parts
          </Button>
        </div>
      )}
      <div
        className="max-h-96 space-y-3 overflow-y-auto rounded-xl border border-border/60 bg-muted/20 p-3 text-sm"
        aria-live="polite"
      >
        <SegmentLines segments={segments} boundarySet={boundarySet} />
        {/*
          `aria-hidden`, inside an `aria-live` region on purpose. Deepgram revises the
          in-progress sentence several times a second, and every revision would otherwise be
          re-announced from the top — the same aria-live pile-up this repo has been bitten
          by before. The sentence is announced once, when it lands as a real segment above.
        */}
        {interim && (
          <p aria-hidden className="leading-relaxed text-muted-foreground-subtle">
            {interim}
          </p>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}

/**
 * The settled lines, apart from the live one. Memoized so the interim sentence — revised
 * several times a second — and the elapsed tick re-render one line, not every segment of a
 * meeting that can run for three hours.
 */
const SegmentLines = memo(function SegmentLines({
  segments,
  boundarySet,
}: {
  segments: SegmentView[];
  boundarySet: Set<number>;
}) {
  // "You", then Speaker 1, 2, ... in order of first appearance — the stored labels' own
  // numbers skip (`speakerDisplayNames`).
  const names = useMemo(() => speakerDisplayNames(segments), [segments]);
  const paragraphs = useMemo(() => groupSegmentsIntoParagraphs(segments, names), [segments, names]);
  const specialSegments = useMemo(
    () => segments.filter((s) => s.status === "failed" || (s.silent && s.status !== "done")),
    [segments]
  );

  return (
    <>
      {paragraphs.map((p, i) => {
        const hasBoundary = p.seqs.some((seq) => boundarySet.has(seq));
        return (
          <div key={`para-${p.startMs}-${i}`} className="space-y-1">
            {hasBoundary && (
              <p className="my-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                Reconnected — voices after this point may get new numbers.
              </p>
            )}
            <p className="leading-relaxed">
              <span className="mr-2 font-mono text-xs tabular-nums text-muted-foreground">
                {formatElapsed(p.startMs)}
              </span>
              <span className="mr-1.5 font-medium text-foreground">{p.speakerName}:</span>
              {p.text}
            </p>
          </div>
        );
      })}
      {specialSegments.map((s) => (
        <div key={`special-${s.seq}`}>
          <p className="leading-relaxed">
            <span className="mr-2 font-mono text-xs tabular-nums text-muted-foreground">
              {formatElapsed(s.startMs)}
            </span>
            <span className={cn("italic", s.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
              {STATUS_COPY[s.status]}
              {s.detail && s.status !== "uploading" ? ` — ${s.detail}` : ""}
            </span>
          </p>
        </div>
      ))}
    </>
  );
});
