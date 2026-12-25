/**
 * Opening a row by resting on it (chat's people list): the pointer has to stay put for a
 * moment, so brushing past opens nothing, and a row someone is working in is never taken away.
 * Pure, so `scripts/smoke-row-hover.ts` can drive it with its own clock.
 */
export const HOVER_OPEN_MS = 120;

export function createRowHover({
  isBusy,
  open,
  delay = HOVER_OPEN_MS,
}: {
  /** Is the open row in use (a draft, a note, a menu)? Asked when the wait ends, not when it starts. */
  isBusy: () => boolean;
  open: (key: string) => void;
  delay?: number;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aim: string | null = null;
  const cancel = () => {
    clearTimeout(timer);
    aim = null;
  };
  return {
    /** The pointer moved over a closed row. More movement in the same row does not restart the wait. */
    over(key: string) {
      if (aim === key) return;
      cancel();
      aim = key;
      timer = setTimeout(() => {
        aim = null;
        if (!isBusy()) open(key);
      }, delay);
    },
    cancel,
  };
}
