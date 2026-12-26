/**
 * "Who spoke" on a meeting's page: the rules behind the star trails.
 *
 * A trail is read as fact ("Maya did most of the talking, and she did it at the end"), so what is
 * pinned here is what makes it true: every paragraph of the transcript is in exactly one turn, a
 * turn opens the paragraph it began in, shares add up, and a colour stays with its person. The
 * rest is geometry that has to survive any meeting: one turn or a thousand, two minutes or five
 * hours, timings that run past the end.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { WhoSpoke } from "../src/components/meetings/meeting-trails";
import { contrastRatio } from "../src/lib/contrast";
import {
  TRAIL_COLORS,
  TRAIL_ROW_HEIGHT,
  TRAIL_SKY,
  meetingTrails,
  nearestTurn,
  trailTicks,
  turnPath,
  type MeetingTrails,
} from "../src/lib/meeting-trails";
import type { TranscriptParagraph } from "../src/lib/transcript-paragraphs";
import { whenStill } from "../src/lib/when-still";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail && !ok ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}
const show = (v: unknown) => JSON.stringify(v);

const S = 1_000;
const MIN = 60 * S;
const NAMES: Record<string, string> = { you: "You" };

/** One paragraph, from `from` to `to` seconds. */
function said(speaker: string | null, from: number, to: number): TranscriptParagraph {
  const speakerName = speaker === null ? "Speaker" : (NAMES[speaker] ?? speaker);
  return { speaker, speakerName, startMs: from * S, endMs: to * S, text: "words", seqs: [from] };
}
/** `voices` taking turns, ten seconds each. */
function roundRobin(voices: (string | null)[], turns: number): TranscriptParagraph[] {
  return Array.from({ length: turns }, (_, i) => said(voices[i % voices.length], i * 10, i * 10 + 9));
}
function must(trails: MeetingTrails | null): MeetingTrails {
  if (!trails) throw new Error("expected trails, got null");
  return trails;
}
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** Every point a path visits, control points included: a curve never leaves their hull. */
function points(path: string): { x: number; y: number }[] {
  const ns = (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: ns.length / 2 }, (_, i) => ({ x: ns[i * 2], y: ns[i * 2 + 1] }));
}

function main() {
  console.log("\nturns");
  {
    const { turns } = must(
      meetingTrails(
        [said("you", 0, 10), said("Maya", 11, 40), said("Maya", 42, 70), said("you", 71, 75), said("Maya", 76, 90)],
        90 * S
      )
    );
    check("paragraphs in a row by one voice are one turn", turns.length === 4, show(turns));
    check("a turn points at the paragraph it began in", show(turns.map((t) => t.paragraph)) === "[0,1,3,4]");
    check("a turn runs from its first word to its last", turns[1].startMs === 11 * S && turns[1].endMs === 70 * S);

    const paused = must(meetingTrails([said("you", 0, 5), said("Maya", 6, 20), said("Maya", 26, 30)], 30 * S));
    check("a pause of six seconds or more starts a new turn", paused.turns.length === 3, show(paused.turns));
  }

  console.log("\nrows");
  {
    const t = must(meetingTrails([said("Maya", 0, 30), said("you", 31, 40), said("Dan", 41, 60)], 60 * S));
    check("you come first, even when someone else opened", show(t.rows.map((r) => r.name)) === show(["You", "Maya", "Dan"]));
    check("you are teal, the others gold then violet", show(t.rows.map((r) => r.tone)) === show(["you", "gold", "violet"]));
    check("each turn is on its own person's row", show(t.turns.map((x) => x.row)) === "[1,0,2]");
    check("a row counts its turns", show(t.rows.map((r) => r.turns)) === "[1,1,1]");
    check("the share is of the talking, not of the meeting", show(t.rows.map((r) => r.share)) === "[15,52,33]", show(t.rows));

    const before = must(meetingTrails(roundRobin(["speaker-0", "you", "speaker-3", "speaker-7"], 12), 120 * S));
    const after = must(meetingTrails(roundRobin(["speaker-0", "you", "Priya", "speaker-7"], 12), 120 * S));
    check("naming a voice changes nobody's colour", show(before.rows.map((r) => r.tone)) === show(after.rows.map((r) => r.tone)));

    const without = must(meetingTrails(roundRobin(["a", "b"], 4), 40 * S));
    check("teal is only ever you", !without.rows.some((r) => r.tone === "you"), show(without.rows));
  }

  console.log("\nmany voices");
  {
    const rows = (n: number) => {
      const voices = ["you", ...Array.from({ length: n - 1 }, (_, i) => `voice ${i + 1}`)];
      return must(meetingTrails(roundRobin(voices, n * 3), n * 30 * S)).rows;
    };
    check("two voices, two rows", rows(2).length === 2);
    check("four voices, four colours", show(rows(4).map((r) => r.tone)) === show(["you", "gold", "violet", "rose"]));
    check("a fifth voice keeps its name, in gray", rows(5)[4].name === "voice 4" && rows(5)[4].tone === "gray", show(rows(5)));
    check("from the sixth on they share a row", rows(6).length === 5 && rows(6)[4].name === "2 others", show(rows(6)));
    check("twelve voices still make five rows", rows(12).length === 5 && rows(12)[4].name === "8 others" && rows(12)[4].turns === 24);
    const shared = must(meetingTrails(roundRobin(["you", "a", "b", "c", "d", "e"], 12), 120 * S));
    check("a turn in the shared row still says whose it was", show(shared.turns.filter((t) => t.row === 4).map((t) => t.name)) === show(["d", "e", "d", "e"]));
  }

  console.log("\nshares");
  {
    const bad: string[] = [];
    for (let n = 2; n <= 12; n++) {
      for (let turns = n; turns < n * 7; turns += 3) {
        const voices = Array.from({ length: n }, (_, i) => (i ? `v${i}` : "you"));
        const t = must(meetingTrails(roundRobin(voices, turns), turns * 10 * S));
        const total = sum(t.rows.map((r) => r.share));
        if (total !== 100) bad.push(`${n} voices, ${turns} turns: ${total}`);
      }
    }
    check("always add up to 100", bad.length === 0, bad[0]);
    const instant = must(meetingTrails([said("you", 0, 0), said("Maya", 5, 5)], 10 * S));
    check("and still do when no turn has a length", show(instant.rows.map((r) => r.share)) === "[50,50]", show(instant.rows));
  }

  console.log("\nwhen there is nothing to show");
  {
    check("no transcript", meetingTrails([], 10 * MIN) === null);
    check("one voice", meetingTrails(roundRobin(["you"], 5), 50 * S) === null);
    check("nobody labelled", meetingTrails(roundRobin([null], 5), 50 * S) === null);
    check("one voice and the rest unknown", meetingTrails(roundRobin(["you", null], 6), 60 * S) === null);
    const partly = must(meetingTrails(roundRobin(["you", null, "Maya"], 9), 90 * S));
    check("part of it unknown: a gray row of its own, last", partly.rows.length === 3 && partly.rows[2].name === "Not sure who" && partly.rows[2].tone === "gray", show(partly.rows));
    check("and its turns say so", partly.turns[1].name === "Not sure who");
  }

  console.log("\nshapes");
  {
    const bad: string[] = [];
    const meetings: [string, TranscriptParagraph[], number][] = [
      ["one exchange", [said("you", 0, 60), said("Maya", 61, 120)], 120 * S],
      ["a thousand turns", roundRobin(["you", "a", "b", "c", "d", "e"], 1_000), 10_000 * S],
      ["a turn past the end", [said("you", 0, 10), said("Maya", 50, 95)], 60 * S],
      ["no recorded length", [said("you", 0, 10), said("Maya", 50, 95)], 0],
      ["turns with no length", [said("you", 0, 0), said("Maya", 60, 60)], 60 * S],
      ["a turn that ends before it starts", [said("you", 5, 2), said("Maya", 60, 58)], 60 * S],
      ["five hours", [said("you", 0, 2), said("Maya", 17_998, 18_000)], 300 * MIN],
    ];
    for (const [name, paragraphs, duration] of meetings) {
      const t = must(meetingTrails(paragraphs, duration));
      for (const width of [150, 208, 560]) {
        for (const turn of t.turns) {
          for (const slim of [1, 0.3]) {
            const ps = points(turnPath(turn, width, t.spanMs, slim));
            const xs = ps.map((p) => p.x);
            const at = `${name}, ${width}px, ${show(turn)}`;
            if (ps.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) bad.push(`not a number: ${at}`);
            if (Math.min(...xs) < 0 || Math.max(...xs) > width) bad.push(`outside the frame: ${at}`);
            if (ps.some((p) => p.y < 0 || p.y > TRAIL_ROW_HEIGHT)) bad.push(`outside its row: ${at}`);
            if (Math.max(...xs) - Math.min(...xs) < 3.99) bad.push(`too thin to see: ${at}`);
          }
        }
      }
    }
    check("every shape is in its row and the frame, and at least 4px wide", bad.length === 0, bad[0]);

    const tall = (seconds: number) => {
      const ys = points(turnPath({ row: 0, name: "", paragraph: 0, startMs: 0, endMs: seconds * S }, 560, 10 * MIN)).map((p) => p.y);
      return Math.max(...ys) - Math.min(...ys);
    };
    check("a longer turn is taller", tall(3) < tall(12) && tall(12) < tall(40), [tall(3), tall(12), tall(40)].join(" "));
  }

  console.log("\nfinding a turn");
  {
    const { turns } = must(meetingTrails(roundRobin(["you", "Maya"], 6), 60 * S)); // you 0-9, 20-29, 40-49
    check("the one under the pointer", nearestTurn(turns, 24 * S, 0) === 2);
    check("else the nearest on that row", nearestTurn(turns, 31 * S, 0) === 2 && nearestTurn(turns, 38 * S, 0) === 4);
    check("never one from another row", turns[nearestTurn(turns, 15 * S, 0)].row === 0);
    check("nothing when the nearest is too far", nearestTurn(turns, 34 * S, 0, 2 * S) === -1);
    check("nothing on a row that is not there", nearestTurn(turns, 0, 7) === -1);
  }

  console.log("\ntimes along the bottom");
  {
    check("round steps, then the end", show(trailTicks(32 * MIN, 5).map((t) => t / MIN)) === "[0,10,20,32]", show(trailTicks(32 * MIN, 5)));
    const bad: string[] = [];
    for (const most of [3, 5]) {
      for (let s = 1; s < 5 * 3600; s += s < 600 ? 7 : 313) {
        const ticks = trailTicks(s * S, most);
        if (ticks[0] !== 0 || ticks[ticks.length - 1] !== s * S) bad.push(`${s}s: ${show(ticks)}`);
        if (ticks.length > most || ticks.length < 2) bad.push(`${s}s: ${ticks.length} of ${most}`);
        for (let i = 1; i < ticks.length; i++) {
          if (ticks[i] - ticks[i - 1] < (s * S) / (most * 2)) bad.push(`${s}s, too close: ${show(ticks)}`);
        }
      }
    }
    check("never crowded, for any length up to five hours", bad.length === 0, bad[0]);
  }

  console.log("\nthe panel");
  {
    const trails = must(meetingTrails(roundRobin(["you", "Maya", null], 9), 90 * S));
    const html = renderToStaticMarkup(React.createElement(WhoSpoke, { trails }));
    const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    check("one Tab stop, however many turns", (html.match(/tabindex="0"/gi) ?? []).length === 1 && !html.includes("<button"));
    check("it is a slider over the turns", /role="slider"[^>]*aria-valuemin="1"[^>]*aria-valuemax="9"[^>]*aria-valuenow="1"/.test(html), html.slice(0, 400));
    check("a screen reader hears name, share and turns together", /Maya , 33% of the talking, 3 turns/.test(text), text);
    check("one turn is not \"1 turns\"", !/\b1 turns/.test(renderToStaticMarkup(React.createElement(WhoSpoke, { trails: must(meetingTrails(roundRobin(["you", "Maya"], 2), 20 * S)) }))));
    const tiny = must(meetingTrails([said("you", 0, 3_000), said("Maya", 3_001, 3_002)], 3_002 * S));
    check("a sliver of talking is not \"0%\"", renderToStaticMarkup(React.createElement(WhoSpoke, { trails: tiny })).includes("&lt;1%"));

    const dim = Object.entries(TRAIL_COLORS).filter(([, color]) => TRAIL_SKY.some((sky) => contrastRatio(color, sky) < 3));
    check("every trail stands out from the sky, 3:1 or better", dim.length === 0, show(dim));
    const css = readFileSync("src/app/theme.css", "utf8");
    const ink = ["night-ink", "night-muted"].map((t) => css.match(new RegExp(`--color-${t}: (#[0-9a-f]{6})`))![1]);
    check("and its words are 4.5:1 or better", ink.every((c) => TRAIL_SKY.every((sky) => contrastRatio(c, sky) >= 4.5)));
    const block = css.slice(css.indexOf("/* ── Who spoke ──"), css.indexOf("/* end who spoke */"));
    check("the sky in the stylesheet is the one checked here", TRAIL_SKY.every((sky) => block.includes(sky)));
    check("the trails draw in under a second", Number(block.match(/trail-draw (\d+)ms/)?.[1]) < 1000);
  }

  // The glow lasts 1.6 seconds and is brightest at the start, so it has to wait for the scroll.
  console.log("\ngoing to the transcript");
  {
    /** When the callback runs, for something that is at `top(ms)` on screen. */
    const settledAt = (top: (ms: number) => number) => {
      let now = 0;
      let next: ((now: number) => void) | null = null;
      let at: number | null = null;
      whenStill({ getBoundingClientRect: () => ({ top: top(now) }) as DOMRect }, () => (at = now), (step) => (next = step));
      for (; next && now < 10_000; now += 16) {
        const step: (now: number) => void = next;
        next = null;
        step(now);
      }
      return at ?? Infinity;
    };
    const long = settledAt((ms) => 90_000 * Math.max(0, 1 - ms / 1500));
    check("a long scroll is over before the glow starts", long >= 1500 && long <= 1700, String(long));
    check("already there: no wait to speak of", settledAt(() => 40) <= 150, String(settledAt(() => 40)));
    const never = settledAt((ms) => ms);
    check("and it never waits for good", never <= 3100, String(never));
  }

  console.log("\nthe page");
  {
    const page = readFileSync("src/app/(clerk)/(app)/(main)/meetings/[id]/page.tsx", "utf8");
    check("every transcript paragraph can be jumped to", page.includes("id={saidId(i)}"));
    const source = readFileSync("src/lib/meeting-trails.ts", "utf8");
    check("meeting-trails.ts stays client-safe", !/@\/db|next\/|from "react"/.test(source));
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll meeting trail checks passed.");
}

main();
