/**
 * "Who spoke": a meeting's transcript as trails, one row per person and one shape per turn.
 *
 * Client-safe: pure functions over the paragraphs the page already has. `meeting-trails.tsx`
 * draws what this decides.
 */

import { MAX_PARAGRAPH_PAUSE_MS, type TranscriptParagraph } from "@/lib/transcript-paragraphs";

/**
 * Colour follows the person: teal is only ever you, and the next three voices keep theirs in
 * the order they first spoke, whatever they are later named. Everyone after that is gray, as
 * is anything the transcript could not put a voice to.
 */
export type TrailTone = "you" | "gold" | "violet" | "rose" | "gray";

export type TrailRow = {
  name: string;
  tone: TrailTone;
  /** Whole percent of the talking. The rows add up to 100. */
  share: number;
  turns: number;
};

/** One person holding the floor. Times are on the recording's clock. */
export type TrailTurn = {
  row: number;
  /** Whose it is: in the row several people share, not the row's name. */
  name: string;
  startMs: number;
  endMs: number;
  /** The transcript paragraph it began in, counted from 0. */
  paragraph: number;
};

export type MeetingTrails = {
  /** What the full width stands for. */
  spanMs: number;
  rows: TrailRow[];
  /** In the order they happened. */
  turns: TrailTurn[];
};

export const TRAIL_ROW_HEIGHT = 34;

/** The panel's sky, lightest first: the same night in light and dark mode. */
export const TRAIL_SKY = ["#12264a", "#0a1020", "#070b16"];

/**
 * Told apart by every pair with full and with colour-blind vision, on every part of the sky.
 * Silver is the exception, being nobody in particular: its row is named beside it, as they all are.
 */
export const TRAIL_COLORS: Record<TrailTone, string> = {
  you: "#38b499",
  gold: "#c4961a",
  violet: "#897cdc",
  rose: "#c93a60",
  gray: "#b3bdc9",
};

/** The id of a paragraph on the meeting's page, for a turn to jump to. */
export const saidId = (paragraph: number) => `said-${paragraph}`;

const OTHER_TONES: TrailTone[] = ["gold", "violet", "rose"];
const UNSURE = "Not sure who";

/**
 * The trails for a transcript, or null when they would say nothing: fewer than two voices, or
 * no voices told apart at all.
 */
export function meetingTrails(paragraphs: readonly TranscriptParagraph[], durationMs: number): MeetingTrails | null {
  const others: string[] = [];
  let you = false;
  let unsure = false;
  for (const { speaker } of paragraphs) {
    if (!speaker) unsure = true;
    else if (speaker === "you") you = true;
    else if (!others.includes(speaker)) others.push(speaker);
  }
  if (others.length + (you ? 1 : 0) < 2) return null;

  const rows: TrailRow[] = [];
  const rowOf = new Map<string | null, number>();
  const addRow = (voices: (string | null)[], name: string, tone: TrailTone) => {
    for (const voice of voices) rowOf.set(voice, rows.length);
    rows.push({ name, tone, share: 0, turns: 0 });
  };
  const nameOf = (voice: string) => paragraphs.find((p) => p.speaker === voice)?.speakerName ?? voice;

  if (you) addRow(["you"], nameOf("you"), "you");
  others.slice(0, OTHER_TONES.length).forEach((voice, i) => addRow([voice], nameOf(voice), OTHER_TONES[i]));
  const rest = others.slice(OTHER_TONES.length);
  if (rest.length > 0) addRow(rest, rest.length === 1 ? nameOf(rest[0]) : `${rest.length} others`, "gray");
  if (unsure) addRow([null], UNSURE, "gray");

  const turns: TrailTurn[] = [];
  const spoken = rows.map(() => 0);
  let lastVoice: string | null | undefined;
  let spanMs = Math.max(durationMs, 1);

  paragraphs.forEach((p, i) => {
    const voice = p.speaker || null;
    const row = rowOf.get(voice)!;
    const endMs = Math.max(p.startMs, p.endMs);
    spanMs = Math.max(spanMs, endMs);
    // At least a moment, so words with no length still count as talking.
    spoken[row] += Math.max(1, endMs - p.startMs);

    const last = turns[turns.length - 1];
    if (last && voice === lastVoice && p.startMs - last.endMs < MAX_PARAGRAPH_PAUSE_MS) {
      last.endMs = Math.max(last.endMs, endMs);
      return;
    }
    turns.push({ row, name: voice ? p.speakerName : UNSURE, startMs: p.startMs, endMs, paragraph: i });
    rows[row].turns++;
    lastVoice = voice;
  });

  wholeShares(spoken).forEach((share, row) => (rows[row].share = share));
  return { spanMs, rows, turns };
}

/** Whole percents that add up to 100: rounded down, then the points left over go to the closest. */
function wholeShares(amounts: number[]): number[] {
  const total = amounts.reduce((a, b) => a + b, 0);
  const exact = amounts.map((a) => (a / total) * 100);
  const shares = exact.map(Math.floor);
  const left = 100 - shares.reduce((a, b) => a + b, 0);
  exact
    .map((e, i) => ({ i, short: e - shares[i] }))
    .sort((a, b) => b.short - a.short)
    .slice(0, left)
    .forEach(({ i }) => shares[i]++);
  return shares;
}

/** Below this the panel is a phone's, and its shapes are finer. */
const NARROW = 320;

/** Where a turn's shape starts and ends across `width`. Never too thin to see. */
export function turnEdges(turn: Pick<TrailTurn, "startMs" | "endMs">, width: number, spanMs: number): [number, number] {
  const least = width < NARROW ? 4 : 5.5;
  const from = (turn.startMs / spanMs) * width;
  const to = (turn.endMs / spanMs) * width;
  if (to - from >= least) return [from, Math.min(width, to)];
  const left = Math.min(Math.max(0, (from + to - least) / 2), width - least);
  return [left, left + least];
}

/**
 * One turn as a soft lens: pointed at both ends, taller the longer it ran. A shape each, so a
 * quick back-and-forth stays separate. `slim` thins it, for the bright line down its middle.
 */
export function turnPath(turn: TrailTurn, width: number, spanMs: number, slim = 1): string {
  const [a, b] = turnEdges(turn, width, spanMs);
  const mid = TRAIL_ROW_HEIGHT / 2;
  const half = (3.2 + 6.3 * (1 - Math.exp(-(turn.endMs - turn.startMs) / 14_000))) * slim;
  const taper = Math.min((b - a) / 2, width < NARROW ? 5 : 7);
  const n = (v: number) => String(Math.round(v * 100) / 100);
  const top = n(mid - half);
  const foot = n(mid + half);
  const [inA, inB] = [n(a + taper), n(b - taper)];
  // Leaves the middle line flat, then arrives at the full height flat: no corner anywhere.
  const [lowA, highA] = [n(a + taper * 0.45), n(a + taper * 0.4)];
  const [lowB, highB] = [n(b - taper * 0.45), n(b - taper * 0.4)];
  return (
    `M${n(a)} ${mid}C${lowA} ${mid} ${highA} ${top} ${inA} ${top}L${inB} ${top}` +
    `C${highB} ${top} ${lowB} ${mid} ${n(b)} ${mid}C${lowB} ${mid} ${highB} ${foot} ${inB} ${foot}` +
    `L${inA} ${foot}C${highA} ${foot} ${lowA} ${mid} ${n(a)} ${mid}Z`
  );
}

/** The turn on `row` at `ms`, or the closest to it, or -1 when none is within `withinMs`. */
export function nearestTurn(turns: readonly TrailTurn[], ms: number, row: number, withinMs = Infinity): number {
  let best = -1;
  let bestGap = Infinity;
  turns.forEach((t, i) => {
    if (t.row !== row) return;
    const gap = Math.max(t.startMs - ms, ms - t.endMs, 0);
    if (gap < bestGap && gap <= withinMs) {
      best = i;
      bestGap = gap;
    }
  });
  return best;
}

const TICK_STEPS_MS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_200, 1_800, 3_600, 7_200, 14_400].map((s) => s * 1_000);

/** Times for the axis: the start, round steps, and the end. At most `most` of them. */
export function trailTicks(spanMs: number, most: number): number[] {
  for (const step of TICK_STEPS_MS) {
    // A step that lands just before the end would sit on top of it.
    const steps = Math.max(1, Math.ceil(spanMs / step - 0.5));
    if (steps < most) return [...Array.from({ length: steps }, (_, i) => i * step), spanMs];
  }
  return [0, spanMs];
}
