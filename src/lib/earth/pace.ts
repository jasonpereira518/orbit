/**
 * How sharp to draw the Earth while it turns, 1 being full. A machine that can't keep up gets a
 * softer one, and gets the sharp one back once it can: a stumble is not a slow machine. Each time
 * sharper turns out to be too much, the next try waits twice as long, so it doesn't flicker.
 */
const TOO_SLOW = 26; // ms a frame
const EASY = 19;
const SOFTEST = 0.4;
const STEP = 0.75;

export function pacer() {
  let [slow, easy, wait, tried] = [16, 0, 90, false];
  const pace = {
    soft: 1,
    /** After every frame of a turn, with how long it took. */
    frame(ms: number) {
      // One long frame is a stumble: only several in a row can add up to slow.
      slow = slow * 0.85 + Math.min(ms, 50) * 0.15;
      easy = slow < EASY ? easy + 1 : 0;
      if (slow > TOO_SLOW && pace.soft > SOFTEST) {
        pace.soft *= STEP;
        [slow, easy, wait, tried] = [16, 0, tried ? wait * 2 : wait, false];
      } else if (easy > wait && pace.soft < 1) {
        pace.soft = Math.min(1, pace.soft / STEP);
        [easy, tried] = [0, true];
      }
    },
  };
  return pace;
}
