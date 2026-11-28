/**
 * How Cosmo writes into a field so it reads as someone typing, not a paste: the steps (how much
 * of the text is in the field, then how long before the next). Pure, no DOM; the browser side
 * that sets the field is `performSteps` in voice-engine.tsx.
 */

/** However long the text, the writing is finished within this. */
export const TYPING_CAP_MS = 7000;
/** A character's keystroke, give or take the jitter. */
const KEY_MS = 34;
const JITTER_MS = 14;
/** A beat after the end of a sentence, a clause, a line. */
const SENTENCE_MS = 150;
const CLAUSE_MS = 70;
const LINE_MS = 190;
/** Roughly what a character costs once the beats are counted in. */
const AVERAGE_MS = 46;

export type TypingStep = {
  /** How many characters of the text are in the field after this step. */
  n: number;
  /** How long to wait before the next step, in ms (0 after the last). */
  wait: number;
};

/**
 * The steps to type `text`: one character at a time at a human pace, with a beat after
 * punctuation and new lines. `rng` (0 to 1) is the jitter, passed in so it can be tested.
 */
export function typingSchedule(text: string, rng: () => number = Math.random): TypingStep[] {
  if (!text) return [];
  // ponytail: one fixed cap. Past about 150 characters it writes a few per step so a long
  // email still lands inside TYPING_CAP_MS; scale the cap with length if long drafts feel rushed.
  const perStep = Math.max(1, Math.ceil((text.length * AVERAGE_MS) / TYPING_CAP_MS));
  const steps: TypingStep[] = [];
  let total = 0;
  for (let n = 0; n < text.length; ) {
    let next = Math.min(text.length, n + perStep);
    // Never half an emoji: a cut after a high surrogate takes its partner too.
    const unit = text.charCodeAt(next - 1);
    if (unit >= 0xd800 && unit <= 0xdbff && next < text.length) next++;
    const last = text[next - 1];
    const beat = last === "\n" ? LINE_MS : ".!?".includes(last) ? SENTENCE_MS : ",;:".includes(last) ? CLAUSE_MS : 0;
    const wait = next >= text.length ? 0 : KEY_MS + (rng() * 2 - 1) * JITTER_MS + beat;
    steps.push({ n: next, wait });
    total += wait;
    n = next;
  }
  if (total > TYPING_CAP_MS) for (const step of steps) step.wait *= TYPING_CAP_MS / total;
  return steps;
}
