/**
 * The code for a failure, held beside its words until whatever draws them takes it, so a
 * report can carry the code without the person reading it.
 *
 * Browser only: on the server one module serves everyone, and a held code would pass from
 * one person's request to another's.
 */

/** Long enough for the pop-up to be drawn, short enough that later words can't pick it up. */
const HOLD_MS = 5_000;

const held = new Map<string, { ref: string; at: number }>();

export function rememberRef(words: string, ref: string, now = Date.now()): void {
  if (typeof window === "undefined") return;
  held.set(words, { ref, at: now });
}

/** The code held for these words, handed over once. */
export function takeRef(words: string, now = Date.now()): string | null {
  if (typeof window === "undefined") return null;
  const entry = held.get(words);
  held.delete(words);
  return entry && now - entry.at <= HOLD_MS ? entry.ref : null;
}
