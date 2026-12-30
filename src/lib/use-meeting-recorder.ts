"use client";

/**
 * The live half of meeting capture: the audio a call plays through this computer, mixed
 * with the user's microphone, cut into ~minute-long WAV chunks.
 *
 * A sibling of `use-voice-recorder.ts` and built the same way — AudioContext made inside
 * the click, the same `/orbit-pcm-worklet.js` tap, the same resample-on-arrival — with two
 * differences that shape everything else:
 *
 * WHERE THE CALL'S AUDIO COMES FROM. A web page cannot read the speakers. It can ask to
 * share a screen, window or tab *with its audio*, which is what `getDisplayMedia` does:
 *   - Google Meet in a tab → share that tab, with "Also share tab audio" on.
 *   - The Zoom app → share the entire screen, with "Also share system audio" on. Windows
 *     and ChromeOS only, and macOS from Chrome 141 on macOS 14.2+.
 * Chromium on desktop only; Safari and Firefox return video without audio. Chrome insists
 * on a video track too, so one is requested at the lowest cost the browser allows and kept
 * — disabled, not stopped, because stopping it can end the capture on some builds.
 *
 * WHY THE MIC IS MIXED IN. What leaves the speakers is everyone *but* the user, so on its
 * own the transcript would have the other side of every exchange and none of the user's
 * own commitments. Both sources feed one worklet node, and the graph downmixes them to
 * mono before the worklet — which matters, because the worklet reads channel 0 only and
 * shared tab audio is stereo.
 *
 * The hook emits chunks and nothing else. Uploading, retrying and transcribing live in
 * `meeting-upload-queue.ts` and the panel.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMotionValue, type MotionValue } from "motion/react";
import { getAudioContextCtor } from "@/lib/audio-context";
import { createDownsampler, encodeWav16, rmsLevel, TARGET_SAMPLE_RATE } from "@/lib/voice-recording";
import { ABSOLUTE_VOICE_RMS, MAX_MEETING_MS, MeetingChunker, type MeetingChunk } from "@/lib/meeting-chunking";
import { LoudnessTimeline } from "@/lib/speaker-map";
import { callKindFromLabel, type CallKind } from "@/lib/call-kind";

const WORKLET_URL = "/orbit-pcm-worklet.js";
const WORKLET_NAME = "orbit-pcm-recorder";
const TICK_MS = 500;
/**
 * Render quanta per worklet message: 12 × 128 = 1,536 samples, ~32 ms at 48 kHz. One message
 * is one resample, one chunker push and ONE live-socket send, so this sets all three rates —
 * ~31 a second instead of ~375 — and Deepgram asks for 20–100 ms per send anyway. The
 * meters are read once per message, the same ~30 Hz they always ran at.
 */
const BATCH_QUANTA = 12;
/** The share's video is never shown or recorded; Chrome just will not give audio without it. */
const IDLE_VIDEO = { frameRate: { ideal: 1, max: 1 }, width: { max: 320 }, height: { max: 240 } };
const LEVEL_ATTACK = 0.5;
const LEVEL_RELEASE = 0.12;
/** No sound from the shared call for this long, mid-meeting, and the user is asked about it. */
export const CALL_QUIET_MS = 60_000;

/** `paused`: still holding the share and mic, but not recording — see `pause`. */
export type MeetingRecorderState = "idle" | "requesting" | "recording" | "paused" | "error";

export type MeetingRecorderErrorCode =
  /** The share picker was closed, or permission was refused. */
  | "cancelled"
  /** Something was shared, but without its audio. The most common mistake by far. */
  | "no-audio"
  | "insecure-context"
  | "unsupported"
  | "unknown";

export type MeetingRecorderEndReason = "user" | "cap" | "share-ended" | "error";

export type RecordedMeetingChunk = MeetingChunk & {
  /** WAV bytes, or null for a silent chunk — the queue sends it as a marker. */
  wav: Uint8Array | null;
};

/** `mic` = no shared call audio at all: the microphone is the only source (phones, Safari). */
export type MeetingSurface = "browser" | "window" | "monitor" | "mic" | null;

export type MeetingRecorderStart = {
  includeMic: boolean;
  /**
   * `display` (default) shares a tab/window/screen's audio, optionally plus the mic —
   * desktop Chromium only. `mic` records from the microphone alone: the meeting is on
   * speaker, or in the room. Same chunker, same upload queue, same analysis.
   */
  source?: "display" | "mic";
  /** Continue a resumed meeting's numbering and timeline. */
  startSeq?: number;
  startOffsetMs?: number;
};

export type UseMeetingRecorderOptions = {
  onChunk: (chunk: RecordedMeetingChunk) => void;
  /**
   * Every 16 kHz frame as it arrives, ahead of the chunker — for a live transcription
   * socket, which must not wait a minute for a chunk. The array is the chunker's own input
   * and is not retained here, so a listener that keeps it must copy it.
   */
  onFrame?: (pcm: Int16Array) => void;
  onStarted?: (info: { surface: MeetingSurface; micActive: boolean; callKind: CallKind | null }) => void;
  onEnd?: (reason: MeetingRecorderEndReason, elapsedMs: number) => void;
  onError?: (code: MeetingRecorderErrorCode) => void;
  /** The mic was asked for and refused, or dropped mid-call. Recording carries on without it. */
  onMicLost?: () => void;
};

export type MeetingRecorderHandle = {
  state: MeetingRecorderState;
  error: MeetingRecorderErrorCode | null;
  /** 0..1 — the call's audio, measured. Stays 0 in mic-only, where the mic is the only source. */
  callLevel: MotionValue<number>;
  /** 0..1 — the user's microphone. Stays 0 when the mic is off. */
  micLevel: MotionValue<number>;
  /** Raw per-source loudness over time, for mapping Deepgram's speakers to "you". */
  loudness: LoudnessTimeline;
  /** This recorder's audio so far, from the sample count. */
  elapsedMs: number;
  /** `mic` from the click on, so a mic-only start never shows share wording; others once shared. */
  surface: MeetingSurface;
  /** The microphone is being heard — in mic-only, always, since it is the only source. */
  micActive: boolean;
  /** Recording right now (false while paused). */
  recording: boolean;
  /**
   * The shared call has been silent for `CALL_QUIET_MS` mid-meeting — a share that went
   * quiet, or the wrong tab. Never set for mic-only recording, where a quiet room is normal.
   */
  callQuiet: boolean;
  /** The user's microphone is muted: the call is still recorded, their side is not. */
  micMuted: boolean;
  /**
   * Mute or unmute the microphone mid-meeting without touching the share or the clock. A no-op
   * when there is no separate mic (none was asked for, or it was lost) — in mic-only mode the
   * mic IS the call, so there is nothing to mute without stopping.
   */
  setMicMuted: (muted: boolean) => void;
  start: (opts: MeetingRecorderStart) => void;
  stop: () => void;
  /**
   * Stop recording WITHOUT letting go of the share or the mic: the last partial chunk is
   * emitted and frames are dropped until `resume`. Returns this recorder's audio so far, in
   * ms. Chrome's "sharing" bar and the mic light stay on — `stop` is what turns them off.
   */
  pause: () => number;
  /** Carry on after `pause` with a fresh clock starting at `startOffsetMs` on the meeting's timeline. */
  resume: (opts: { startSeq?: number; startOffsetMs: number }) => void;
  reset: () => void;
};

/**
 * Whether this browser can record a meeting at all. Desktop Chromium is the only engine
 * that returns audio from `getDisplayMedia`, but there is no way to ask without prompting —
 * so this checks for the API and a desktop-width, pointer-driven screen, and the recorder
 * reports `no-audio` if a browser hands back video only.
 */
export function isMeetingCaptureSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!window.isSecureContext) return false;
  if (!getAudioContextCtor() || typeof AudioWorkletNode === "undefined") return false;
  if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") return false;
  return window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
}

/**
 * Whether this browser can record a meeting through the microphone alone — every modern
 * browser on a secure origin, phones included. No width or pointer gate: the point is
 * exactly the devices `isMeetingCaptureSupported` refuses.
 */
export function isMicMeetingCaptureSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!window.isSecureContext) return false;
  if (!getAudioContextCtor() || typeof AudioWorkletNode === "undefined") return false;
  return typeof navigator.mediaDevices?.getUserMedia === "function";
}

export function useMeetingRecorder(options: UseMeetingRecorderOptions): MeetingRecorderHandle {
  const cb = useRef(options);
  useLayoutEffect(() => {
    cb.current = options;
  });

  const [state, setState] = useState<MeetingRecorderState>("idle");
  const [error, setError] = useState<MeetingRecorderErrorCode | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [surface, setSurface] = useState<MeetingSurface>(null);
  const [micActive, setMicActive] = useState(false);
  const [callQuiet, setCallQuiet] = useState(false);
  const [micMuted, setMicMutedState] = useState(false);
  const callLevel = useMotionValue(0);
  const micLevel = useMotionValue(0);
  const loudnessRef = useRef(new LoudnessTimeline());

  const ctxRef = useRef<AudioContext | null>(null);
  const displayRef = useRef<MediaStream | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const nodesRef = useRef<AudioNode[]>([]);
  const micGainRef = useRef<GainNode | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const chunkerRef = useRef<MeetingChunker | null>(null);
  /**
   * What the worklet handler reads on every frame, kept in one mutable bag so `resume` can
   * swap the chunker and clock without re-wiring the audio graph.
   */
  const runRef = useRef<{
    chunker: MeetingChunker;
    downsample: ReturnType<typeof createDownsampler>;
    capMs: number;
    paused: boolean;
    lastSoundMs: number;
    quiet: boolean;
  } | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sessionRef = useRef(0);
  const endedRef = useRef(true);

  const teardown = useCallback(() => {
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;

    const worklet = workletRef.current;
    if (worklet) {
      try {
        worklet.port.postMessage("stop");
      } catch {
        // Already gone.
      }
      worklet.port.onmessage = null;
    }
    workletRef.current = null;
    for (const node of nodesRef.current) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    nodesRef.current = [];
    micGainRef.current = null;

    // Stopping every track is what takes down Chrome's "sharing" bar and the mic light.
    // A meeting recorder that keeps either up after Stop is a trust problem.
    for (const stream of [displayRef.current, micRef.current]) {
      for (const track of stream?.getTracks() ?? []) {
        track.onended = null;
        track.stop();
      }
    }
    displayRef.current = null;
    micRef.current = null;

    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});

    runRef.current = null;
    callLevel.set(0);
    micLevel.set(0);
    setMicActive(false);
    setCallQuiet(false);
    setMicMutedState(false);
  }, [callLevel, micLevel]);

  /** Stop, emit the final chunk, tear down. Safe to call twice. */
  const finish = useCallback(
    (reason: MeetingRecorderEndReason) => {
      if (endedRef.current) return;
      endedRef.current = true;
      const chunker = chunkerRef.current;
      chunkerRef.current = null;
      const elapsed = chunker?.elapsedMs ?? 0;
      const last = chunker?.flush();
      teardown();
      if (last) cb.current.onChunk(withWav(last));
      setState("idle");
      cb.current.onEnd?.(reason, elapsed);
    },
    [teardown]
  );

  const fail = useCallback(
    (code: MeetingRecorderErrorCode) => {
      endedRef.current = true;
      chunkerRef.current = null;
      teardown();
      setState("error");
      setError(code);
      cb.current.onError?.(code);
    },
    [teardown]
  );

  const stop = useCallback(() => finish("user"), [finish]);

  const reset = useCallback(() => {
    setState((s) => (s === "error" ? "idle" : s));
    setError(null);
  }, []);

  const setMicMuted = useCallback(
    (muted: boolean) => {
      const track = micRef.current?.getAudioTracks()[0];
      if (!track) return;
      // A disabled track delivers silence into the graph; the track and the permission stay,
      // so unmuting is instant and needs no new prompt. (Chrome's mic indicator stays on.)
      track.enabled = !muted;
      const ctx = ctxRef.current;
      const gain = micGainRef.current;
      if (ctx && gain) {
        gain.gain.setTargetAtTime(muted ? 0.0 : 1.0, ctx.currentTime, 0.01);
      }
      if (muted) micLevel.set(0);
      setMicMutedState(muted);
    },
    [micLevel]
  );

  const pause = useCallback((): number => {
    const run = runRef.current;
    if (endedRef.current || !run || run.paused) return chunkerRef.current?.elapsedMs ?? 0;
    // From here the worklet handler drops every frame, so the flush below is the last audio
    // of this stretch and `elapsedMs` stops moving — paused time is not meeting time.
    run.paused = true;
    // Stop the graph, not just the handler: a running context keeps the worklet posting and
    // both analysers working for a pause that can last the rest of the call. The share and
    // the mic stay open (resume needs no picker); `resume` restarts the context.
    workletRef.current?.port.postMessage("reset");
    void ctxRef.current?.suspend().catch(() => {});
    const last = run.chunker.flush();
    if (last) cb.current.onChunk(withWav(last));
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
    setElapsedMs(run.chunker.elapsedMs);
    callLevel.set(0);
    micLevel.set(0);
    run.quiet = false;
    setCallQuiet(false);
    setState("paused");
    return run.chunker.elapsedMs;
  }, [callLevel, micLevel]);

  const resume = useCallback((opts: { startSeq?: number; startOffsetMs: number }) => {
    const run = runRef.current;
    const ctx = ctxRef.current;
    if (endedRef.current || !run || !ctx || !run.paused) return;
    // Same as a hard resume, minus the picker: a new chunker on the meeting's timeline, a new
    // resampler and loudness timeline. The audio graph and the share are untouched.
    const chunker = new MeetingChunker({ startSeq: opts.startSeq ?? 0, startOffsetMs: opts.startOffsetMs });
    chunkerRef.current = chunker;
    run.chunker = chunker;
    run.downsample = createDownsampler(ctx.sampleRate);
    run.capMs = MAX_MEETING_MS - opts.startOffsetMs;
    run.lastSoundMs = 0;
    run.quiet = false;
    loudnessRef.current = new LoudnessTimeline();
    // `pause` suspended it (and Chrome can suspend an idle background context on its own).
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    setElapsedMs(0);
    tickRef.current = setInterval(() => setElapsedMs(chunker.elapsedMs), TICK_MS);
    run.paused = false;
    setState("recording");
  }, []);

  const start = useCallback(
    (opts: MeetingRecorderStart) => {
      if (!endedRef.current) return;
      const micOnly = opts.source === "mic";
      if (micOnly ? !isMicMeetingCaptureSupported() : !isMeetingCaptureSupported()) {
        fail(typeof window !== "undefined" && !window.isSecureContext ? "insecure-context" : "unsupported");
        return;
      }
      const session = ++sessionRef.current;
      setError(null);
      setCallQuiet(false);
      setMicMutedState(false);
      setElapsedMs(0);
      setSurface(micOnly ? "mic" : null);
      setState("requesting");
      loudnessRef.current = new LoudnessTimeline();

      // INSIDE THE CLICK, before any await — see `use-voice-recorder.ts`. The share picker
      // can sit open for a while, and a context built after it is liable to come back
      // suspended by the autoplay policy. Default rate, not 16 kHz: the stream is resampled
      // on arrival anyway, and a context whose rate differs from a capture track's is the
      // one combination browsers have historically refused to connect.
      const Ctor = getAudioContextCtor()!;
      const ctx = new Ctor();
      ctxRef.current = ctx;

      // Also inside the click: `getDisplayMedia` requires transient activation. Mic-only
      // asks for the microphone instead — with echo cancellation and noise suppression OFF,
      // because those are tuned to remove exactly the far-end-through-speaker audio this
      // mode exists to keep.
      const displayRequest = micOnly
        ? navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
          })
        : requestDisplayAudio();

      void (async () => {
        let display: MediaStream;
        try {
          display = await displayRequest;
        } catch (err) {
          if (session !== sessionRef.current) return;
          const name = err instanceof Error ? err.name : "";
          fail(name === "NotAllowedError" || name === "AbortError" ? "cancelled" : "unknown");
          return;
        }
        if (session !== sessionRef.current) {
          for (const t of display.getTracks()) t.stop();
          return;
        }
        displayRef.current = display;

        const audioTrack = display.getAudioTracks()[0];
        if (!audioTrack) {
          fail("no-audio");
          return;
        }
        const videoTrack = display.getVideoTracks()[0];
        const shared = (videoTrack?.getSettings() as MediaTrackSettings & { displaySurface?: string })
          ?.displaySurface;
        const sharedSurface: MeetingSurface = micOnly
          ? "mic"
          : shared === "browser" || shared === "window" || shared === "monitor"
            ? shared
            : null;
        const callKind = micOnly ? null : callKindFromLabel(videoTrack?.label);
        // Kept, not stopped — see the header. Disabled so nothing renders it, and held to the
        // cheapest capture again here: the TypeError fallback below asks for plain
        // `video: true`, which would otherwise capture the full screen at full rate.
        if (videoTrack) {
          videoTrack.enabled = false;
          void videoTrack.applyConstraints(IDLE_VIDEO).catch(() => {});
        }

        // The mic is best-effort. A meeting with only the call's audio is still worth
        // recording, so a refusal carries on without it and says so. In mic-only mode the
        // microphone IS the call source, so there is no second stream to ask for.
        let mic: MediaStream | null = null;
        if (opts.includeMic && !micOnly) {
          try {
            mic = await navigator.mediaDevices.getUserMedia({
              audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
          } catch {
            cb.current.onMicLost?.();
          }
          if (session !== sessionRef.current) {
            for (const t of mic?.getTracks() ?? []) t.stop();
            return;
          }
        }
        micRef.current = mic;

        try {
          if (ctx.state === "suspended") await ctx.resume();
          await ctx.audioWorklet.addModule(WORKLET_URL);
        } catch {
          if (session === sessionRef.current) fail("unknown");
          return;
        }
        if (session !== sessionRef.current) return;

        const worklet = new AudioWorkletNode(ctx, WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          // THE DOWNMIX. Shared tab audio is stereo and the worklet reads channel 0 only;
          // channelCount 1 + "explicit" + "speakers" makes the graph fold L+R (and the mic)
          // into mono before it arrives, instead of silently dropping the right channel.
          channelCount: 1,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: { batchQuanta: BATCH_QUANTA },
        });
        const nodes: AudioNode[] = [worklet];

        const callSource = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
        const callAnalyser = ctx.createAnalyser();
        callAnalyser.fftSize = 1024;
        callSource.connect(worklet);
        callSource.connect(callAnalyser);
        nodes.push(callSource, callAnalyser);

        let micAnalyser: AnalyserNode | null = null;
        let micGain: GainNode | null = null;
        if (mic) {
          const micSource = ctx.createMediaStreamSource(mic);
          micAnalyser = ctx.createAnalyser();
          micAnalyser.fftSize = 1024;
          micGain = ctx.createGain();
          micGainRef.current = micGain;
          micSource.connect(micGain);
          micGain.connect(worklet);
          micSource.connect(micAnalyser);
          nodes.push(micSource, micAnalyser, micGain);
        }
        // Never connected to the speakers: the call is already playing, and routing the mic
        // out would be feedback.

        const chunker = new MeetingChunker({
          startSeq: opts.startSeq ?? 0,
          startOffsetMs: opts.startOffsetMs ?? 0,
        });
        chunkerRef.current = chunker;
        // Stateful: per-frame `downsampleTo16k` drops the fractional tail of every 128-sample
        // frame, which over an hour is most of a minute — see `createDownsampler`.
        const run = {
          chunker,
          downsample: createDownsampler(ctx.sampleRate),
          capMs: MAX_MEETING_MS - (opts.startOffsetMs ?? 0),
          paused: false,
          lastSoundMs: 0,
          quiet: false,
        };
        runRef.current = run;
        const callMeterBuf = new Float32Array(callAnalyser.fftSize);
        const micMeterBuf = new Float32Array(1024);
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (session !== sessionRef.current || chunkerRef.current !== run.chunker) return;
          // Paused: the share is still open but nothing is recorded, metered or streamed.
          if (run.paused) return;
          const frame = event.data;
          if (!frame || frame.length === 0) return;
          const { chunker } = run;

          // Once per message (~30 Hz, see BATCH_QUANTA).
          callAnalyser.getFloatTimeDomainData(callMeterBuf);
          const callRms = rmsLevel(callMeterBuf);
          // Mic-only: this source IS the microphone, so it moves the mic meter.
          smooth(micOnly ? micLevel : callLevel, callRms);
          if (!micOnly) {
            // Raw loudness, not the meter's dB-scaled `callRms`: the same floor the chunker
            // calls "sound", so the two cannot disagree about what silence is.
            if (timeDomainRms(callMeterBuf) >= ABSOLUTE_VOICE_RMS) run.lastSoundMs = chunker.elapsedMs;
            const quiet = chunker.elapsedMs - run.lastSoundMs > CALL_QUIET_MS;
            if (quiet !== run.quiet) {
              run.quiet = quiet;
              setCallQuiet(quiet);
            }
          }
          let micRms = 0;
          if (micAnalyser) {
            micAnalyser.getFloatTimeDomainData(micMeterBuf);
            micRms = rmsLevel(micMeterBuf);
            smooth(micLevel, micRms);

            // Acoustic echo suppression: when the call is speaking and the mic is only hearing
            // bleed from the speakers (mic is substantially lower than call), duck the mic gain
            // so call audio doesn't duplicate into the worklet recording.
            if (micGain) {
              const callSpeaking = callRms > 0.025;
              const isBleed = callSpeaking && micRms < callRms * 0.75;
              const targetGain = isBleed ? 0.0 : 1.0;
              micGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.015);
            }
          }
          // Raw values, not the smoothed motion values above — smoothing is for the eye,
          // and would blur exactly the loudness contrast the speaker map depends on.
          loudnessRef.current.push({ atMs: chunker.elapsedMs, mic: micRms, call: callRms });

          const resampled = run.downsample(frame);
          if (resampled.length === 0) return;
          cb.current.onFrame?.(resampled);
          // Chunk boundaries come from here — the audio clock — never from a timer. This
          // tab spends the meeting in the background, where timers are throttled.
          for (const chunk of chunker.push(resampled)) cb.current.onChunk(withWav(chunk));

          // The cap stops and KEEPS the recording, like voice notes.
          if (chunker.elapsedMs >= run.capMs) finish("cap");
        };

        nodesRef.current = nodes;
        workletRef.current = worklet;
        endedRef.current = false;

        // "Stop sharing" in Chrome's own bar ends the track, not our session. Treat it as
        // Stop: the recording so far is kept and analyzed, never thrown away.
        audioTrack.onended = () => finish("share-ended");
        if (mic) {
          const micTrack = mic.getAudioTracks()[0];
          if (micTrack) {
            micTrack.onended = () => {
              setMicActive(false);
              micLevel.set(0);
              cb.current.onMicLost?.();
            };
          }
        }

        setSurface(sharedSurface);
        setMicActive(micOnly || Boolean(mic));
        setState("recording");
        cb.current.onStarted?.({ surface: sharedSurface, micActive: micOnly || Boolean(mic), callKind });

        // Display only. The clock the recording actually runs on is the sample count; a
        // throttled interval just makes the number on screen update less often.
        tickRef.current = setInterval(() => {
          setElapsedMs(chunker.elapsedMs);
        }, TICK_MS);
      })();
    },
    [callLevel, micLevel, fail, finish]
  );

  // Leaving the page mid-meeting would lose the chunk in progress (everything before it is
  // already in the outbox). The browser's own prompt is the only warning that can fire here.
  useEffect(() => {
    if (state !== "recording") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [state]);

  // A phone that dims and locks stops the microphone, so a mic-only meeting keeps the screen
  // awake. Asked again on every return to the tab, because a hidden page loses the lock; and
  // iOS leaves the context interrupted after a lock, so it is resumed here as well.
  useEffect(() => {
    if (state !== "recording" || surface !== "mic") return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      const ctx = ctxRef.current;
      if (ctx && ctx.state !== "running" && ctx.state !== "closed") void ctx.resume().catch(() => {});
      if (lock && !lock.released) return;
      void navigator.wakeLock?.request("screen").then(
        (l) => {
          if (done) void l.release().catch(() => {});
          else lock = l;
        },
        () => {}
      );
    };
    wake();
    document.addEventListener("visibilitychange", wake);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", wake);
      void lock?.release().catch(() => {});
    };
  }, [state, surface]);

  // Unmounting mid-recording (an in-app navigation) must not leave the share or the mic
  // live. The partial chunk is flushed through `finish` so what was heard is still sent.
  useEffect(
    () => () => {
      finish("user");
      teardown();
      // And a start still waiting on the share picker or mic prompt stops what it is handed.
      sessionRef.current++;
    },
    [finish, teardown]
  );

  return {
    state,
    error,
    callLevel,
    micLevel,
    loudness: loudnessRef.current,
    elapsedMs,
    surface,
    micActive,
    recording: state === "recording",
    callQuiet,
    micMuted,
    setMicMuted,
    start,
    stop,
    pause,
    resume,
    reset,
  };
}

/** Plain RMS of a time-domain float buffer (-1..1) — not the meter's dB-scaled `rmsLevel`. */
function timeDomainRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

function smooth(level: MotionValue<number>, measured: number) {
  const current = level.get();
  level.set(current + (measured - current) * (measured > current ? LEVEL_ATTACK : LEVEL_RELEASE));
}

function withWav(chunk: MeetingChunk): RecordedMeetingChunk {
  return { ...chunk, wav: chunk.silent ? null : encodeWav16(chunk.samples, TARGET_SAMPLE_RATE) };
}

/**
 * Ask for something to share, with its audio.
 *
 * `systemAudio: "include"` puts the "share system audio" option in the picker for a whole
 * screen; `selfBrowserSurface: "exclude"` keeps Orbit's own tab out of it, since sharing
 * the recorder with itself captures nothing. The video constraints ask for the cheapest
 * track the browser will give. Unknown dictionary members are ignored by WebIDL, so
 * browsers that do not know an option simply show their default picker.
 */
async function requestDisplayAudio(): Promise<MediaStream> {
  const options = {
    video: IDLE_VIDEO,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      // Keep the call audible to the user while it is being captured.
      suppressLocalAudioPlayback: false,
    },
    systemAudio: "include",
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    preferCurrentTab: false,
    monitorTypeSurfaces: "include",
  } as DisplayMediaStreamOptions;
  try {
    return await navigator.mediaDevices.getDisplayMedia(options);
  } catch (err) {
    // Chromium throws TypeError for a constraint combination it dislikes BEFORE showing a
    // prompt, so activation is still live and the plain form works — see screenshot-capture.
    if (err instanceof TypeError) {
      return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    }
    throw err;
  }
}
