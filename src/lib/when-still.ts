const STILL_MS = 100;
const GIVE_UP_MS = 3000;

/**
 * Calls back once an element has stopped moving on screen, which is how to know that a smooth
 * scroll has landed. There is an event for that, `scrollend`, but older Safari hasn't got it and
 * nothing sends it when there was nowhere to scroll.
 */
export function whenStill(
  el: Pick<Element, "getBoundingClientRect">,
  then: () => void,
  nextFrame: (step: (now: number) => void) => unknown = requestAnimationFrame
): void {
  let top = NaN;
  let began: number | null = null;
  let since = 0;
  const step = (now: number) => {
    began ??= now;
    const at = el.getBoundingClientRect().top;
    if (at !== top) since = now;
    top = at;
    if (now - since >= STILL_MS || now - began >= GIVE_UP_MS) then();
    else nextFrame(step);
  };
  nextFrame(step);
}
