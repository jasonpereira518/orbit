"use client";

/**
 * "Who spoke", on a meeting's page: a row per person, a star trail per turn. Pointing at a turn
 * says who, when and their first words; opening one goes to it in the transcript below.
 *
 * It is drawn at the panel's real width, not stretched to it, so a turn keeps its shape on a
 * phone. The whole drawing is one control, a slider over the turns: a long meeting has hundreds
 * of them, far too thin to tap and too many to Tab through. Mouse, finger and arrow keys all
 * land on the nearest one. The transcript is the version in words.
 */

import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { flashSection } from "@/components/layout/section-flash";
import { formatElapsed } from "@/lib/format-elapsed";
import {
  nearestTurn,
  saidId,
  trailTicks,
  turnEdges,
  turnPath,
  TRAIL_COLORS,
  TRAIL_ROW_HEIGHT as ROW,
  type MeetingTrails,
} from "@/lib/meeting-trails";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { whenStill } from "@/lib/when-still";

/** How far from a turn the mouse may be and still mean it. A tap means the nearest, however far. */
const MOUSE_REACH_PX = 14;
const PAGE_OF_TURNS = 10;

type Chosen = {
  turn: number;
  /** Checked against the turn, so renaming a voice can't leave someone else's words up. */
  paragraph: number;
  words: string;
  by: "mouse" | "touch" | "keys";
};

/** The start of what was said, read from the transcript on the page rather than sent twice. */
function wordsAt(paragraph: number): string {
  return document.getElementById(saidId(paragraph))?.querySelector("p")?.textContent?.slice(0, 200) ?? "";
}

function openInTranscript(paragraph: number) {
  const el = document.getElementById(saidId(paragraph));
  if (!el) return;
  const fold = el.closest("details");
  if (fold) fold.open = true;
  el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  el.focus({ preventScroll: true });
  // The glow is brightest at the start, so not before the scroll has landed.
  whenStill(el, () => flashSection(el.id));
}

export function WhoSpoke({ trails }: { trails: MeetingTrails }) {
  const { rows, turns, spanMs } = trails;
  const plot = useRef<HTMLDivElement>(null);
  const pointer = useRef("mouse");
  const [width, setWidth] = useState(0);
  const [chosen, setChosen] = useState<Chosen | null>(null);

  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const active = chosen && turns[chosen.turn]?.paragraph === chosen.paragraph ? turns[chosen.turn] : null;
  const choose = useCallback(
    (turn: number, by: Chosen["by"]) => {
      setChosen((was) => {
        if (turn < 0) return null;
        if (was?.turn === turn && was.by === by && was.paragraph === turns[turn].paragraph) return was;
        const { paragraph } = turns[turn];
        return { turn, paragraph, by, words: wordsAt(paragraph) };
      });
    },
    [turns]
  );

  function turnAt(e: MouseEvent<HTMLDivElement>, reach: number) {
    const box = e.currentTarget.getBoundingClientRect();
    const row = Math.min(rows.length - 1, Math.max(0, Math.floor((e.clientY - box.top) / ROW)));
    const msPerPx = spanMs / box.width;
    return nearestTurn(turns, (e.clientX - box.left) * msPerPx, row, reach * msPerPx);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // The browser's own: Alt and the left arrow is Back.
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const now = active ? chosen!.turn : 0;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openInTranscript(turns[now].paragraph);
      return;
    }
    const last = turns.length - 1;
    const beside = (step: number) => {
      const { row, startMs, endMs } = turns[now];
      return nearestTurn(turns, (startMs + endMs) / 2, row + step);
    };
    const next: Record<string, () => number> = {
      ArrowRight: () => now + 1,
      ArrowLeft: () => now - 1,
      ArrowDown: () => beside(1),
      ArrowUp: () => beside(-1),
      PageDown: () => Math.min(last, now + PAGE_OF_TURNS),
      PageUp: () => Math.max(0, now - PAGE_OF_TURNS),
      Home: () => 0,
      End: () => last,
    };
    const to = next[e.key]?.();
    if (to === undefined) return;
    e.preventDefault();
    if (to >= 0 && to <= last) choose(to, "keys");
  }

  const spoken = active ?? turns[0];
  const edges = active && width > 0 ? turnEdges(active, width, spanMs) : null;

  return (
    <section
      aria-labelledby="who-spoke"
      className="trail-sky relative overflow-hidden rounded-2xl p-5 text-night-ink ring-1 ring-white/10 ring-inset"
    >
      <Dust />
      <div className="relative">
        <h2 id="who-spoke" className="mb-2.5 text-sm font-medium">
          Who spoke
        </h2>

        <div className="flex">
          <ul className="w-24 shrink-0 text-[13px] sm:w-33">
            {rows.map((row, i) => (
              <li key={i} className="flex items-center" style={{ height: ROW }}>
                <span className="truncate pr-2" title={row.name}>
                  {row.name}
                </span>
                <span className="sr-only">
                  , {percent(row.share)} of the talking, {row.turns} {row.turns === 1 ? "turn" : "turns"}
                </span>
              </li>
            ))}
          </ul>

          <div
            ref={plot}
            role="slider"
            tabIndex={0}
            aria-label="Turns in this meeting. Press Enter to read one in the transcript."
            aria-valuemin={1}
            aria-valuemax={turns.length}
            aria-valuenow={active ? chosen!.turn + 1 : 1}
            aria-valuetext={`${spoken.name}, ${formatElapsed(spoken.startMs)}${active && chosen!.words ? `. ${chosen!.words}` : ""}`}
            className="relative min-w-0 flex-1 cursor-pointer rounded-md outline-2 outline-offset-4 outline-transparent focus-visible:outline-white/70"
            onKeyDown={onKeyDown}
            onFocus={(e) => {
              if (!active && e.currentTarget.matches(":focus-visible")) choose(0, "keys");
            }}
            onPointerDown={(e) => (pointer.current = e.pointerType)}
            onPointerMove={(e) => {
              if (e.pointerType === "mouse") choose(turnAt(e, MOUSE_REACH_PX), "mouse");
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") choose(-1, "mouse");
            }}
            onClick={(e) => {
              if (pointer.current !== "mouse") {
                choose(turnAt(e, Infinity), "touch");
                return;
              }
              const turn = turnAt(e, MOUSE_REACH_PX);
              if (turn >= 0) openInTranscript(turns[turn].paragraph);
            }}
          >
            {rows.map((row, i) => (
              <span
                key={i}
                aria-hidden
                className="absolute inset-x-0 h-px opacity-45"
                style={{ top: (i + 0.5) * ROW - 0.5, background: TRAIL_COLORS[row.tone] }}
              />
            ))}
            {width > 0 && <Trails trails={trails} width={width} />}
            {edges && (
              <span
                aria-hidden
                className="pointer-events-none absolute rounded-[9px] bg-white/15 ring-[1.5px] ring-white/90"
                style={{ left: edges[0] - 2, width: edges[1] - edges[0] + 4, top: active!.row * ROW + 3, height: ROW - 6 }}
              />
            )}
          </div>

          <ul aria-hidden className="w-10 shrink-0 text-right text-xs text-night-muted tabular-nums">
            {rows.map((row, i) => (
              <li key={i} className="flex items-center justify-end" style={{ height: ROW }}>
                {percent(row.share)}
              </li>
            ))}
          </ul>
        </div>

        <div aria-hidden className="relative mt-1.5 mr-10 ml-24 h-4 text-2xs text-night-muted tabular-nums sm:ml-33">
          {width > 0 &&
            trailTicks(spanMs, width < 320 ? 3 : 5).map((ms, i, all) => (
              <span
                key={ms}
                className="absolute"
                style={{
                  left: `${(ms / spanMs) * 100}%`,
                  transform: `translateX(${i === 0 ? 0 : i === all.length - 1 ? -100 : -50}%)`,
                }}
              >
                {formatElapsed(ms)}
              </span>
            ))}
        </div>

        <div className="mt-3 flex min-h-9 items-center gap-2 border-t border-white/10 pt-2.5 text-[13px] text-night-muted pointer-coarse:min-h-12">
          {active ? (
            <>
              <span className="max-w-[40%] shrink-0 truncate font-medium text-night-ink">{active.name}</span>
              <span className="shrink-0 tabular-nums">{formatElapsed(active.startMs)}</span>
              <span className="min-w-0 flex-1 truncate">{chosen!.words}</span>
              {/* A mouse clicks the turn and the keyboard has Enter; only a tap has nothing left. */}
              {chosen!.by === "touch" && (
                <button
                  type="button"
                  className="-my-1 shrink-0 rounded-md px-2 py-1 font-medium text-night-ink outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 pointer-coarse:min-h-11"
                  onClick={() => openInTranscript(active.paragraph)}
                >
                  Open
                </button>
              )}
            </>
          ) : (
            <span>
              <span className="pointer-coarse:hidden">Point at</span>
              <span className="hidden pointer-coarse:inline">Tap</span> a turn to see what was said.
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

/** Background stars, scattered once and the same on every meeting: they stand for nothing. */
const DUST = (() => {
  let seed = 11;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: 80 }, () => ({
    cx: `${(next() * 100).toFixed(1)}%`,
    cy: `${(next() * 100).toFixed(1)}%`,
    r: next() < 0.2 ? 0.9 : 0.5,
    opacity: (0.12 + next() * 0.45).toFixed(2),
  }));
})();

const Dust = memo(function Dust() {
  return (
    <svg aria-hidden className="absolute inset-0 size-full" fill="rgb(232 243 241)">
      {DUST.map((star, i) => (
        <circle key={i} {...star} />
      ))}
    </svg>
  );
});

const percent = (share: number) => (share === 0 ? "<1%" : `${share}%`);

/**
 * The drawing alone, so pointing at a turn doesn't redraw a thousand others. Three layers: the
 * glow, the trail, and the light down its middle. The blurs are on whole `<svg>` elements because
 * Safari ignores CSS filters on what is inside one.
 */
const Trails = memo(function Trails({ trails, width }: { trails: MeetingTrails; width: number }) {
  const { rows, turns, spanMs } = trails;
  const height = rows.length * ROW;
  const paths = (slim?: number) =>
    rows.map((_, row) =>
      turns
        .filter((t) => t.row === row)
        .map((t) => turnPath(t, width, spanMs, slim))
        .join("")
    );
  const trail = paths();
  const layer = (d: string[], className: string, fill?: string) => (
    <svg width={width} height={height} className={`absolute inset-0 overflow-visible ${className}`}>
      {d.map((path, row) => (
        <path key={row} d={path} fill={fill ?? TRAIL_COLORS[rows[row].tone]} transform={`translate(0 ${row * ROW})`} />
      ))}
    </svg>
  );
  return (
    <div aria-hidden className="trail-draw pointer-events-none absolute inset-0">
      {layer(trail, "opacity-75 blur-[7px]")}
      {layer(trail, "")}
      {layer(paths(0.3), "opacity-50 blur-[1.5px]", "#fff")}
    </div>
  );
});
