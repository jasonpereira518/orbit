"use client";

/**
 * The floating recorder's live wave: the last five seconds of the meeting, moving right to left,
 * teal when you are louder and gold when the call is. Silence is a row of dots. It is there to
 * show that Orbit can hear, which a pulsing dot can't.
 *
 * A canvas, because forty bars changing for a whole meeting would otherwise be laid out and
 * painted by the browser many times a second. It draws on animation frames, so a hidden tab
 * costs nothing. It reads the levels rather than subscribing to them: see `Meter` in
 * `meeting-capture-panel.tsx` for what a subscription did to a tab left in the background.
 *
 * Hidden from screen readers, so the recorder still announces only what it did before.
 */

import { memo, useEffect, useRef, useState } from "react";
import type { MotionValue } from "motion/react";
import { BAR_MS, createWave, talkingNow, type Wave, type WaveVoice } from "@/lib/sound-wave";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { cn } from "@/lib/utils";

const BAR_WIDTH = 3;
const BAR_STEP = 5;
/** Thirty times a second: a meeting is long, often on a battery, and this moves slowly. */
const FRAME_MS = 1000 / 30 - 2;
/** With reduced motion the wave steps once a second instead of sliding. */
const CALM_BARS = 1000 / BAR_MS;

const COLOR = { you: "--wave-you", call: "--wave-call", quiet: "--wave-quiet" } as const;

/** `slide` is how far the newest bar has come in, from 0 to 1. */
function paint(canvas: HTMLCanvasElement, wave: Wave | null, slide: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const bars = wave?.bars ?? [];
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  // Checked every time: zooming or changing screens changes the ratio and nothing else.
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
  if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
  const style = getComputedStyle(canvas);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = "round";
  ctx.lineWidth = BAR_WIDTH;
  for (const who of ["quiet", "you", "call"] as const) {
    ctx.beginPath();
    for (let i = 0; i * BAR_STEP <= width + BAR_STEP; i++) {
      const bar = bars[bars.length - 1 - i];
      if ((bar?.voice ?? "quiet") !== who) continue;
      // The newest waits just past the right edge and slides in.
      const x = width + BAR_WIDTH / 2 - (i + slide) * BAR_STEP;
      // Round caps add the bar's width, and a line of no length would draw nothing at all.
      const half = Math.max(0.01, ((bar?.height ?? 0) * (height - BAR_WIDTH)) / 2);
      ctx.moveTo(x, height / 2 - half);
      ctx.lineTo(x, height / 2 + half);
    }
    ctx.strokeStyle = style.getPropertyValue(COLOR[who]);
    ctx.stroke();
  }
}

export const SoundWave = memo(function SoundWave({
  micLevel,
  callLevel,
  micOnly,
  micOn,
  callOn,
  muted,
  live,
}: {
  micLevel: MotionValue<number>;
  callLevel: MotionValue<number>;
  /** An in-person recording: one microphone, so one voice and no names. */
  micOnly: boolean;
  /** Your microphone is part of this recording. */
  micOn: boolean;
  /** A call is being shared. */
  callOn: boolean;
  muted: boolean;
  /** Recording now. Paused, the wave holds still and fades. */
  live: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wave = useRef<Wave | null>(null);
  const calm = usePrefersReducedMotion();
  const [talking, setTalking] = useState<WaveVoice | null>(null);
  // Stopping lets go of the microphone and the call, but what is on the paused wave still came
  // from them, so its names stay as they were.
  const [names, setNames] = useState({ micOn, callOn });
  if (live && (names.micOn !== micOn || names.callOn !== callOn)) setNames({ micOn, callOn });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => paint(canvas, wave.current, 1));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // A fresh one after a pause, or what you said before it would light your name again.
  useEffect(() => {
    if (live) wave.current = createWave();
  }, [live]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !live) return;
    let request = 0;
    let paintedAt = 0;
    let count = 0;

    const frame = (now: number) => {
      request = requestAnimationFrame(frame);
      const heard = wave.current;
      if (!heard) return;
      const before = Math.floor(count / CALM_BARS);
      count += heard.hear(now, {
        mic: micLevel.get(),
        call: callLevel.get(),
        at: Math.max(micLevel.updatedAt, callLevel.updatedAt),
        muted,
        micOnly,
      });
      const stepped = Math.floor(count / CALM_BARS) > before;
      if (calm ? !stepped : now - paintedAt < FRAME_MS) return;
      paintedAt = now;
      paint(canvas, heard, calm ? 1 : heard.progress(now));
      setTalking(talkingNow(heard.bars));
    };
    request = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(request);
      setTalking(null);
    };
  }, [live, calm, muted, micOnly, micLevel, callLevel]);

  return (
    <div aria-hidden="true" className="sound-wave min-w-0 flex-1">
      <canvas
        ref={canvasRef}
        className={cn("block h-6.5 w-full transition-opacity duration-slow ease-house", !live && "opacity-40")}
      />
      {!micOnly && names.callOn && (
        <div className="mt-1 flex gap-3 text-xs">
          {names.micOn && <Voice voice="you" name="You" talking={talking === "you"} />}
          <Voice voice="call" name="The call" talking={talking === "call"} />
        </div>
      )}
    </div>
  );
});

function Voice({ voice, name, talking }: { voice: WaveVoice; name: string; talking: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 transition-colors duration-base",
        talking ? "text-ink" : "text-muted-foreground"
      )}
    >
      <span
        className={cn("size-1.5 rounded-full transition-opacity duration-base", !talking && "opacity-50")}
        style={{ background: `var(${COLOR[voice]})` }}
      />
      {name}
    </span>
  );
}
