/**
 * The code for a failure, and what was thrown, held beside its words until whatever draws them
 * takes them. So a report can carry the code without the person reading it, and an admin can read
 * what was thrown, which is never sent anywhere.
 *
 * Browser only: on the server one module serves everyone, and what is held would pass from
 * one person's request to another's.
 */

/** Long enough for the pop-up to be drawn, short enough that later words can't pick it up. */
const HOLD_MS = 5_000;

function holder() {
  const held = new Map<string, { value: string; at: number }>();
  return {
    /** Null leaves nothing of an earlier failure behind under the same words. */
    remember(words: string, value: string | null, now = Date.now()): void {
      if (typeof window === "undefined") return;
      if (value) held.set(words, { value, at: now });
      else held.delete(words);
    },
    /** What is held for these words, handed over once. */
    take(words: string, now = Date.now()): string | null {
      if (typeof window === "undefined") return null;
      const entry = held.get(words);
      held.delete(words);
      return entry && now - entry.at <= HOLD_MS ? entry.value : null;
    },
  };
}

export const { remember: rememberRef, take: takeRef } = holder();
export const { remember: rememberThrown, take: takeThrown } = holder();
