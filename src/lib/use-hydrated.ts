import { useSyncExternalStore } from "react";

/**
 * False during SSR and the hydrating render, true afterwards. For text that depends on the
 * reader's timezone: the server cannot know it, so the text waits for the browser.
 */
export function useHydrated() {
  return useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
}
