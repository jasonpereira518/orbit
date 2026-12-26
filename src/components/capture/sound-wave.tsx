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
import { BAR_MS, pushBar, talkingNow, waveBar, type WaveBar, type WaveVoice } from "@/lib/sound-wave";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { cn } from "@/lib/utils";

const BAR_WIDTH = 3;
const BAR_STEP = 5;
/** Thirty times a second: a meeting is long, often on a battery, and this moves slowly. */
const FRAME_MS = 1000 / 30 - 2;
/** With reduced motion the wave steps once a second instead of sliding. */
const CALM_BARS = 1000 / BAR_MS;
/** After a gap like this the tab was hidden, and what was on the wave is no longer the last five seconds. */
const STALE_MS = 1000;

const COLOR = { you: "--wave-you", call: "--wave-call", quiet: "--wave-quiet" } as const;

function paint(canvas: HTMLCanvasElement, bars: readonly WaveBar[], slide: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.width / ratio;
  const height = canvas.height / ratio;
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
  /** Something is shared. Not after a reload, until Resume. */
  callOn: boolean;
  muted: boolean;
  /** Recording now. Paused, the wave holds still and fades. */
  live: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bars = useRef<WaveBar[]>([]);
  const calm = usePrefersReducedMotion();
  const [talking, setTalking] = useState<WaveVoice | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
      paint(canvas, bars.current, 1);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !live) return;
    let request = 0;
    let barAt = performance.now();
    let paintedAt = 0;
    let count = 0;
    let mic = 0;
    let call = 0;

    const frame = (now: number) => {
      request = requestAnimationFrame(frame);
      if (now - barAt > STALE_MS) {
        bars.current = [];
        barAt = now;
      }
      // The loudest moment in each bar, so a short word isn't missed between two looks.
      mic = Math.max(mic, micLevel.get());
      call = Math.max(call, callLevel.get());

      let stepped = false;
      if (now - barAt >= BAR_MS) {
        const bar = waveBar({ mic, call, muted, micOnly }, bars.current);
        // As many as are due, so the wave keeps time however late a frame is.
        for (; now - barAt >= BAR_MS; barAt += BAR_MS) {
          bars.current = pushBar(bars.current, bar);
          if (++count % CALM_BARS === 0) stepped = true;
        }
        mic = 0;
        call = 0;
      }
      if (calm ? !stepped : now - paintedAt < FRAME_MS) return;
      paintedAt = now;
      paint(canvas, bars.current, calm ? 1 : (now - barAt) / BAR_MS);
      setTalking(talkingNow(bars.current));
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
      {!micOnly && callOn && (
        <div className="mt-1 flex gap-3 text-xs">
          {micOn && <Voice voice="you" name="You" talking={talking === "you"} />}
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
